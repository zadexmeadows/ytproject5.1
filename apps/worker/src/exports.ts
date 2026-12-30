import { Worker } from 'bullmq';
import { EXPORT_QUEUE_NAME, type ExportQueueJob } from '@ytbot/shared';
import { env } from './lib/env';
import { processExportJob } from './export/exportProcessor';
import { logger } from './lib/logger';
const worker = new Worker<ExportQueueJob>(
  EXPORT_QUEUE_NAME,
  async (job) => processExportJob(job.data.exportJobId, job.attemptsMade + 1 >= (job.opts.attempts ?? 1)),
  { connection: { url: env.REDIS_URL, maxRetriesPerRequest: null }, concurrency: 1 },
);
worker.on('failed', (job, err) => logger.error({ err, id: job?.id }, 'Export failed'));
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    await worker.close();
    process.exit(0);
  });
