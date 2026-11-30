import { createServer } from 'node:http';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { closePool, pool } from './db/pool.js';
import { PaymentWorker } from './modules/ticketing/application/payment-worker.js';
import { TicketingRepository } from './modules/ticketing/infrastructure/ticketing-repository.js';
import { TicketingMetrics } from './modules/ticketing/infrastructure/ticketing-metrics.js';

async function main(): Promise<void> {
  const config = loadConfig();
  if (process.argv.includes('--worker')) {
    await pool.query('SELECT 1');
    const metrics = new TicketingMetrics();
    const worker = new PaymentWorker(new TicketingRepository(pool, metrics), { metrics });
    worker.start();
    console.log('Payment worker is ready.');
    const stop = async () => {
      await worker.stop();
      await closePool();
      process.exit(0);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return;
  }

  const server = createServer(createApp({ config }));
  server.listen(config.port, config.host, () => {
    console.log(`Catraca web server is listening on port ${config.port}.`);
  });

  const stop = () => {
    server.close(() => {
      void closePool().finally(() => process.exit(0));
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch(async () => {
  console.error('Application failed to start; verify required configuration and database health.');
  await closePool();
  process.exitCode = 1;
});