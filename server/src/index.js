import { createApp } from './app.js';

const app = createApp();
const addr = await app.listen();
if (app.cfg.runJobs) app.jobs.start();

console.log(`\nSecureVault listening on http://localhost:${addr.port}  (${app.cfg.isProd ? 'production' : 'development'})`);
if (!app.cfg.isProd) console.log('Verification / reset codes are printed in this console (see README for production mail setup).\n');

const shutdown = async (signal) => {
  console.log(`\n${signal} received, shutting down...`);
  await app.close();
  process.exit(0);
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
