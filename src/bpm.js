import { spawn } from 'node:child_process';
import MusicTempo from 'music-tempo';

const SAMPLE_RATE = 22050;
const ANALYSIS_SECONDS = 90;
const MIN_SECONDS = 10;
const TIMEOUT_MS = 30_000;
const MAX_PCM_BYTES = SAMPLE_RATE * ANALYSIS_SECONDS * 4;

function decodePcm(filePath) {
  const ffmpegPath = process.env.FFMPEG_PATH || 'ffmpeg';

  return new Promise((resolve) => {
    let settled = false;
    let bytes = 0;
    const chunks = [];

    const process = spawn(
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
      process.kill('SIGKILL');
      resolve(value);
    };

    const timer = setTimeout(() => finish(null), TIMEOUT_MS);

    process.on('error', () => finish(null));
    process.stdout.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      if (bytes > MAX_PCM_BYTES) {
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    process.on('close', (code) => {
      if (settled) return;
      if (code !== 0 || bytes === 0) finish(null);
      else finish(Buffer.concat(chunks));
    });
  });
}

/**
 * Decode a bounded portion of the track and run beat tracking on it.
 * Embedded BPM tags are not used here; this is the audio itself.
 */
export async function analyzeBpm(filePath, durationHint = null) {
  if (Number.isFinite(durationHint) && durationHint > 0 && durationHint < MIN_SECONDS) {
    return null;
  }

  const pcm = await decodePcm(filePath);
  if (!pcm || pcm.length < SAMPLE_RATE * MIN_SECONDS * 4) return null;

  try {
    const samples = new Float32Array(
      pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength),
    );
    const result = new MusicTempo(samples);
    const bpm = Number(result?.tempo);
    if (!Number.isFinite(bpm) || bpm < 30 || bpm > 300) return null;
    return Math.round(bpm * 10) / 10;
  } catch {
    return null;
  }
}
