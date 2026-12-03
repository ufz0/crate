import { spawn } from 'node:child_process';

// A compact, encoding- and volume-tolerant fingerprint. The decoded slice is
// short enough to keep uploads fast and fingerprints small, but long enough to
// capture the shape of a track.
const SAMPLE_RATE = 11025;
const ANALYSIS_SECONDS = 60;
const MIN_SECONDS = 0.8;
const TIMEOUT_MS = 30_000;
const MAX_PCM_BYTES = SAMPLE_RATE * (ANALYSIS_SECONDS + 1) * 4;

const FRAME_SIZE = 2048;
const HOP_SIZE = 1024;
const BAND_COUNT = 8;
const MIN_BAND_HZ = 80;
const MAX_BAND_HZ = 5000;
const MAX_FRAMES = 512;
// Frames quieter than this (relative to the loudest frame) mostly carry noise.
const RELATIVE_FRAME_FLOOR = 0.03;
const ABSOLUTE_FRAME_FLOOR = 1e-5;

const WAVEFORM_POINTS = 96;

function decodePcm(filePath) {
  const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';

  return new Promise((resolve) => {
    let settled = false;
    let bytes = 0;
    const chunks = [];

    const child = spawn(
      ffmpegPath,
      [
        '-hide_banner',
        '-v',
        'error',
        '-nostdin',
        '-i',
        filePath,
        '-map',
        '0:a:0',
        '-vn',
        '-t',
        String(ANALYSIS_SECONDS),
        '-ac',
        '1',
        '-ar',
        String(SAMPLE_RATE),
        '-f',
        'f32le',
        '-acodec',
        'pcm_f32le',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );

    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), TIMEOUT_MS);

    child.on('error', () => finish(null));
    child.stdout.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > MAX_PCM_BYTES) {
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    child.on('close', (code) => {
      if (settled) return;
      if (code !== 0 || bytes === 0) finish(null);
      else finish(Buffer.concat(chunks));
    });
  });
}

/* ------------------------------------------------------------------ */
/* Signal helpers                                                      */
/* ------------------------------------------------------------------ */

function hannWindow(size) {
  const window = new Float64Array(size);
  for (let i = 0; i < size; i += 1) {
    window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
  }
  return window;
}

const WINDOW = hannWindow(FRAME_SIZE);

// In-place iterative radix-2 FFT. No dependency, no allocation per frame.
function fft(re, im) {
  const n = re.length;

  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }

  for (let length = 2; length <= n; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const stepRe = Math.cos(angle);
    const stepIm = Math.sin(angle);
    const half = length >> 1;
    for (let start = 0; start < n; start += length) {
      let curRe = 1;
      let curIm = 0;
      for (let offset = 0; offset < half; offset += 1) {
        const left = start + offset;
        const right = left + half;
        const vRe = re[right] * curRe - im[right] * curIm;
        const vIm = re[right] * curIm + im[right] * curRe;
        const uRe = re[left];
        const uIm = im[left];
        re[left] = uRe + vRe;
        im[left] = uIm + vIm;
        re[right] = uRe - vRe;
        im[right] = uIm - vIm;
        const nextRe = curRe * stepRe - curIm * stepIm;
        curIm = curRe * stepIm + curIm * stepRe;
        curRe = nextRe;
      }
    }
  }
}

function bandBinEdges() {
  const edges = [];
  for (let index = 0; index <= BAND_COUNT; index += 1) {
    const hz =
      MIN_BAND_HZ * (MAX_BAND_HZ / MIN_BAND_HZ) ** (index / BAND_COUNT);
    edges.push(Math.round((hz * FRAME_SIZE) / SAMPLE_RATE));
  }
  // Guarantee at least one bin per band even at low sample rates.
  for (let index = 1; index < edges.length; index += 1) {
    if (edges[index] <= edges[index - 1]) edges[index] = edges[index - 1] + 1;
  }
  return edges;
}

const BAND_EDGES = bandBinEdges();

function wavePeaks(samples) {
  const peaks = new Array(WAVEFORM_POINTS).fill(0);
  if (samples.length === 0) return peaks;

  const bucketSize = samples.length / WAVEFORM_POINTS;
  let maxRms = 0;
  for (let point = 0; point < WAVEFORM_POINTS; point += 1) {
    const start = Math.floor(point * bucketSize);
    const end = Math.max(start + 1, Math.floor((point + 1) * bucketSize));
    let sum = 0;
    for (let index = start; index < end && index < samples.length; index += 1) {
      sum += samples[index] * samples[index];
    }
    const rms = Math.sqrt(sum / Math.max(1, Math.min(end, samples.length) - start));
    peaks[point] = rms;
    if (rms > maxRms) maxRms = rms;
  }

  if (maxRms <= 0) return peaks.map(() => 0);
  return peaks.map((rms) =>
    Math.max(0, Math.min(100, Math.round((rms / maxRms) * 100))),
  );
}

/**
 * Turn PCM into per-frame log band energies plus the dominant pitch. The pitch
 * is kept separate from the band vector so steady tones in the same band can
 * still be told apart.
 */
function frameFeatures(samples) {
  const frameCount = Math.max(
    0,
    Math.floor((samples.length - FRAME_SIZE) / HOP_SIZE) + 1,
  );
  if (frameCount < 8) return [];

  const raw = [];
  let loudestRms = 0;

  for (let frame = 0; frame < frameCount; frame += 1) {
    const start = frame * HOP_SIZE;
    let sum = 0;
    for (let index = 0; index < FRAME_SIZE; index += 1) {
      const sample = samples[start + index];
      sum += sample * sample;
    }
    const rms = Math.sqrt(sum / FRAME_SIZE);
    if (rms > loudestRms) loudestRms = rms;
    raw.push({ start, rms });
  }

  if (loudestRms <= 0) return [];
  const floor = Math.max(ABSOLUTE_FRAME_FLOOR, loudestRms * RELATIVE_FRAME_FLOOR);

  const re = new Float64Array(FRAME_SIZE);
  const im = new Float64Array(FRAME_SIZE);
  const power = new Float64Array(FRAME_SIZE / 2 + 1);
  const features = [];

  for (const frame of raw) {
    if (frame.rms < floor) continue;

    for (let index = 0; index < FRAME_SIZE; index += 1) {
      re[index] = samples[frame.start + index] * WINDOW[index];
      im[index] = 0;
    }
    fft(re, im);

    let totalPower = 0;
    for (let bin = 1; bin < power.length; bin += 1) {
      power[bin] = re[bin] * re[bin] + im[bin] * im[bin];
      totalPower += power[bin];
    }
    if (totalPower <= 0) continue;

    const bands = new Array(BAND_COUNT);
    for (let band = 0; band < BAND_COUNT; band += 1) {
      let bandPower = 0;
      const from = BAND_EDGES[band];
      const to = Math.min(BAND_EDGES[band + 1], power.length);
      for (let bin = from; bin < to; bin += 1) bandPower += power[bin];
      bands[band] = Math.log10(bandPower + 1e-12);
    }

    let peakBin = 1;
    for (let bin = 2; bin < power.length; bin += 1) {
      if (power[bin] > power[peakBin]) peakBin = bin;
    }

    // Parabolic interpolation around the peak gives a stable pitch estimate
    // even for short windows and leaves less than one FFT bin of error.
    let delta = 0;
    if (peakBin > 1 && peakBin < power.length - 1) {
      const left = Math.log(power[peakBin - 1] + 1e-24);
      const middle = Math.log(power[peakBin] + 1e-24);
      const right = Math.log(power[peakBin + 1] + 1e-24);
      const denominator = left - 2 * middle + right;
      if (Math.abs(denominator) > 1e-12) {
        delta = Math.max(-0.5, Math.min(0.5, (0.5 * (left - right)) / denominator));
      }
    }
    const peakHz = ((peakBin + delta) * SAMPLE_RATE) / FRAME_SIZE;
    const peakFeature = Math.log2(Math.max(20, peakHz));

    // Feature 8 is the log peak frequency. Dominance is recovered during
    // comparison from the band energies, so it is not stored separately.
    features.push([...bands, peakFeature]);
  }

  if (features.length < 4) return [];

  if (features.length <= MAX_FRAMES) return features;

  const compacted = [];
  for (let index = 0; index < MAX_FRAMES; index += 1) {
    const start = Math.floor((index * features.length) / MAX_FRAMES);
    const end = Math.max(
      start + 1,
      Math.floor(((index + 1) * features.length) / MAX_FRAMES),
    );
    const average = new Array(features[0].length).fill(0);
    for (let row = start; row < end; row += 1) {
      for (let column = 0; column < average.length; column += 1) {
        average[column] += features[row][column];
      }
    }
    compacted.push(average.map((value) => value / (end - start)));
  }
  return compacted;
}

function roundFeatures(features) {
  return features.map((row) => row.map((value) => Math.round(value * 1000) / 1000));
}

/**
 * Decode a bounded slice of an audio file and build a display waveform plus a
 * similarity fingerprint. Resolves null for unreadable, too-short, or silent
 * files. Never throws.
 */
export async function analyzeFingerprint(filePath, durationHint = null) {
  try {
    if (
      Number.isFinite(durationHint) &&
      durationHint > 0 &&
      durationHint < MIN_SECONDS
    ) {
      return null;
    }

    const pcm = await decodePcm(filePath);
    if (!pcm || pcm.length < SAMPLE_RATE * MIN_SECONDS * 4) return null;

    const samples = new Float32Array(
      pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength),
    );
    const waveform = wavePeaks(samples);
    const features = frameFeatures(samples);
    if (features.length === 0) return null;

    return {
      waveform,
      fingerprint: roundFeatures(features),
    };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Comparison                                                          */
/* ------------------------------------------------------------------ */

function parseFingerprint(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || value.length === 0) return null;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function frameShape(row) {
  const bands = row.slice(0, BAND_COUNT);
  let mean = 0;
  for (const value of bands) mean += value;
  mean /= BAND_COUNT;

  let norm = 0;
  const shape = new Array(BAND_COUNT);
  for (let index = 0; index < BAND_COUNT; index += 1) {
    const value = bands[index] - mean;
    shape[index] = value;
    norm += value * value;
  }
  norm = Math.sqrt(norm);
  if (norm < 1e-9) return null;
  return shape.map((value) => value / norm);
}

function logEnergy(row) {
  let power = 0;
  for (let index = 0; index < BAND_COUNT; index += 1) {
    power += 10 ** row[index];
  }
  return Math.log10(power + 1e-12);
}

function prepare(fingerprint) {
  const rows = parseFingerprint(fingerprint);
  if (!rows || rows.length === 0) return null;

  const valid = rows.filter(
    (row) =>
      Array.isArray(row) &&
      row.length >= BAND_COUNT &&
      row.slice(0, BAND_COUNT).every((value) => Number.isFinite(value)),
  );
  if (valid.length < 4) return null;

  const shapes = valid.map(frameShape);
  const energies = valid.map(logEnergy);
  const peak = valid.map((row) =>
    Number.isFinite(row[BAND_COUNT]) ? row[BAND_COUNT] : null,
  );

  let maxEnergy = -Infinity;
  for (const value of energies) if (value > maxEnergy) maxEnergy = value;
  const weights = energies.map((value) => 10 ** (value - maxEnergy));

  const profile = new Array(BAND_COUNT).fill(0);
  let weightSum = 0;
  for (let index = 0; index < shapes.length; index += 1) {
    if (!shapes[index]) continue;
    for (let band = 0; band < BAND_COUNT; band += 1) {
      profile[band] += shapes[index][band] * weights[index];
    }
    weightSum += weights[index];
  }
  let profileNorm = 0;
  for (let band = 0; band < BAND_COUNT; band += 1) {
    profile[band] /= weightSum || 1;
    profileNorm += profile[band] * profile[band];
  }
  profileNorm = Math.sqrt(profileNorm);
  if (profileNorm > 1e-9) {
    for (let band = 0; band < BAND_COUNT; band += 1) {
      profile[band] /= profileNorm;
    }
  } else {
    profile.fill(0);
  }

  return {
    shapes,
    energies,
    weights,
    peak,
    profile,
    // A tonal track puts most of its energy in one band. Only then is a pitch
    // comparison meaningful; broadband music should not be punished for it.
    tonalRatio:
      valid.reduce((count, row) => {
        const max = Math.max(...row.slice(0, BAND_COUNT));
        return count + (max - logEnergy(row) > Math.log10(0.45) ? 1 : 0);
      }, 0) / valid.length,
  };
}

function dot(a, b) {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += a[index] * b[index];
  return sum;
}

function correlation(a, b) {
  const length = Math.min(a.length, b.length);
  if (length < 3) return null;

  let meanA = 0;
  let meanB = 0;
  for (let index = 0; index < length; index += 1) {
    meanA += a[index];
    meanB += b[index];
  }
  meanA /= length;
  meanB /= length;

  let covariance = 0;
  let varianceA = 0;
  let varianceB = 0;
  for (let index = 0; index < length; index += 1) {
    const da = a[index] - meanA;
    const db = b[index] - meanB;
    covariance += da * db;
    varianceA += da * da;
    varianceB += db * db;
  }
  if (varianceA < 1e-9 || varianceB < 1e-9) return null;
  return covariance / Math.sqrt(varianceA * varianceB);
}

function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function compareAtShift(a, b, shift) {
  const startA = Math.max(0, -shift);
  const startB = Math.max(0, shift);
  const length = Math.min(a.shapes.length - startA, b.shapes.length - startB);
  if (length < 4) return null;

  let shapeSum = 0;
  let shapeWeight = 0;
  for (let offset = 0; offset < length; offset += 1) {
    const shapeA = a.shapes[startA + offset];
    const shapeB = b.shapes[startB + offset];
    if (!shapeA || !shapeB) continue;
    const weight = Math.sqrt(a.weights[startA + offset] * b.weights[startB + offset]);
    shapeSum += dot(shapeA, shapeB) * weight;
    shapeWeight += weight;
  }
  if (shapeWeight <= 0) return null;

  const overlapA = a.energies.slice(startA, startA + length);
  const overlapB = b.energies.slice(startB, startB + length);
  const envelope = correlation(overlapA, overlapB);

  const overlapPeakA = a.peak.slice(startA, startA + length);
  const overlapPeakB = b.peak.slice(startB, startB + length);
  const peakDiffs = [];
  for (let index = 0; index < length; index += 1) {
    const peakA = overlapPeakA[index];
    const peakB = overlapPeakB[index];
    if (Number.isFinite(peakA) && Number.isFinite(peakB)) {
      peakDiffs.push(Math.abs(peakA - peakB));
    }
  }

  return {
    frameScore: Math.max(0, Math.min(1, shapeSum / shapeWeight)),
    envelope,
    pitchDifference: median(peakDiffs),
  };
}

/**
 * Compare two stored fingerprints. Returns a score in [0, 1]; 0 means no
 * meaningful overlap. Gain changes cancel out; codecs and small encoder delays
 * are tolerated by normalising each frame and searching a few frame offsets.
 */
export function fingerprintSimilarity(fingerprintA, fingerprintB) {
  const a = prepare(fingerprintA);
  const b = prepare(fingerprintB);
  if (!a || !b) return 0;

  const profileScore = Math.max(0, Math.min(1, dot(a.profile, b.profile)));

  // A weak average spectral shape cannot be rescued by frame alignment.
  // 0.55 * profileScore is a safe upper bound on the final score here.
  if (profileScore < 0.5) return 0.55 * profileScore;

  let best = null;
  let bestScore = -1;
  for (let shift = -2; shift <= 2; shift += 1) {
    const candidate = compareAtShift(a, b, shift);
    if (!candidate) continue;

    let candidateScore = 0.55 * profileScore + 0.45 * candidate.frameScore;
    if (candidate.envelope !== null) {
      // A steady tone has no usable time envelope; the spectral shape alone has
      // to decide, in which case the weights already sum to one.
      candidateScore *= 0.8 + 0.2 * Math.max(0, Math.min(1, candidate.envelope));
    }
    if (candidateScore > bestScore) {
      best = candidate;
      bestScore = candidateScore;
    }
  }
  if (!best) return 0;

  let score = bestScore;

  if (
    best.pitchDifference !== null &&
    a.tonalRatio >= 0.6 &&
    b.tonalRatio >= 0.6
  ) {
    // Two clearly tonal recordings a whole step or more apart are different
    // performances, even when they share a band's worth of energy.
    const tolerance = 0.02; // octaves
    if (best.pitchDifference > tolerance) {
      score *= Math.max(0, 1 - (best.pitchDifference - tolerance) / 0.05);
    }
  }

  return Math.max(0, Math.min(1, score));
}
