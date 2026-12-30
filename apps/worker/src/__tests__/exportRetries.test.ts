import { beforeEach, describe, expect, it, vi } from 'vitest';
import { processExportJob } from '../export/exportProcessor';

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(), update: vi.fn(), publish: vi.fn(), query: vi.fn()
}));
vi.mock('@ytbot/db', () => ({
  prisma: { exportJob: { findUnique: mocks.findUnique, update: mocks.update } },
  findMessagesForExport: mocks.query
}));
vi.mock('../lib/realtime', () => ({ publishRealtime: mocks.publish, nowEventTime: () => '' }));
vi.mock('../lib/env', () => ({ env: { EXPORT_DIR: '.' } }));
vi.mock('../lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn() } }));

describe('export queue attempts', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.findUnique.mockResolvedValue({ id: 'job', status: 'PENDING', filters: {} });
    mocks.publish.mockResolvedValue(undefined);
  });

  it.each([[false, 'PENDING'], [true, 'FAILED']] as const)('propagates failures on finalAttempt=%s', async (final, status) => {
    mocks.query.mockRejectedValue(new Error('interrupted'));
    await expect(processExportJob('job', final)).rejects.toThrow('interrupted');
    expect(mocks.update.mock.calls.map(([write]) => write.data.status)).toEqual(['PROCESSING', status]);
  });

  it('skips a completed job on redelivery', async () => {
    mocks.findUnique.mockResolvedValue({ status: 'COMPLETED' });
    await processExportJob('job');
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
