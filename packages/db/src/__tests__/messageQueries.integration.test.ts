import { randomUUID } from 'node:crypto';
import { sessionWindows } from '../sessionWindows';
import { describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { countMessages, findMessagesForExport } from '../messageQueries';

const databaseUrl = process.env.TEST_DATABASE_URL ?? '';

describe.skipIf(!databaseUrl)('message query integration', () => {
  it('splits on stream switches and exact 30-minute gaps before filtering exports', async () => {
    const db = new PrismaClient({ datasourceUrl: databaseUrl });
    const primary = randomUUID(), other = randomUUID(), a = randomUUID(), b = randomUUID();
    try {
      await db.$transaction(async tx => {
        await tx.$executeRaw`CREATE TEMP TABLE streams ON COMMIT DROP AS SELECT * FROM public.streams WITH NO DATA`;
        await tx.$executeRaw`CREATE TEMP TABLE chat_messages ON COMMIT DROP AS SELECT * FROM public.chat_messages WITH NO DATA`;
        await tx.$executeRaw`INSERT INTO pg_temp.streams(id) VALUES (${a}::uuid), (${b}::uuid)`;
        for (const [author, stream, minute] of [
          [primary, a, 0], [other, b, 1], [primary, a, 2], [primary, b, 3],
          [other, a, 4], [primary, a, 5], [primary, a, 35], [other, a, 36], [primary, a, 37]
        ] as const) {
          await tx.$executeRaw`INSERT INTO pg_temp.chat_messages(id, author_id, stream_id, captured_at, message_text)
            VALUES (gen_random_uuid(), ${author}::uuid, ${stream}::uuid, ${new Date(minute * 60000)}, ${String(minute)})`;
        }
        const windows = await tx.$queryRaw<{ total_messages: number }[]>`
          SELECT * FROM (${sessionWindows([primary])}) w ORDER BY session_number`;
        expect(windows.map(w => w.total_messages)).toEqual([2, 1, 1, 2]);
        const rows = await findMessagesForExport(tx, { streamId: a, timelineAuthorId: primary, authorIds: [primary, other] });
        expect(rows.map(row => row.messageText)).toEqual(['0', '2', '5', '35', '36', '37']);
      });
    } finally {
      await db.$disconnect();
    }
  });

  it('counts messages with an empty filter set', async () => {
    const db = new PrismaClient({
      datasources: {
        db: {
          url: databaseUrl
        }
      }
    });

    const count = await countMessages(db, {});
    expect(Number.isInteger(count)).toBe(true);
    await db.$disconnect();
  });
});
