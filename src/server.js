import { createApp } from './app.js';

const { app, config, close } = createApp();

const server = app.listen(config.port, config.host, () => {
  console.log(`Crate is listening on http://${config.host}:${config.port}`);
  console.log(`Data directory: ${config.dataDir}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down.`);
  const forceTimer = setTimeout(() => {
    console.error('Shutdown timed out.');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  server.close(() => {
    close();
    clearTimeout(forceTimer);
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
