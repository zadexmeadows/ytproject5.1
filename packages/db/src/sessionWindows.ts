import { Prisma } from '@prisma/client';
import { SESSION_GAP_MINUTES } from '@ytbot/shared';

interface WindowFilters {
  from?: Date | null | undefined;
  to?: Date | null | undefined;
  streamId?: string | undefined;
}

// Filter streams after grouping so switching A → B → A always starts a new session.
export function sessionWindows(authorIds: string[], filters: WindowFilters = {}) {
  const authors = Prisma.join(authorIds.map(id => Prisma.sql`${id}::uuid`));
  return Prisma.sql`
    WITH ordered AS (
      SELECT m.id, m.author_id, m.stream_id, m.captured_at,
        CASE WHEN lag(m.stream_id) OVER w IS DISTINCT FROM m.stream_id
          OR m.captured_at - lag(m.captured_at) OVER w >= ${SESSION_GAP_MINUTES} * interval '1 minute'
          THEN 1 ELSE 0 END AS boundary
      FROM chat_messages m JOIN streams s ON s.id = m.stream_id AND s.deleted_at IS NULL
      WHERE m.author_id IN (${authors})
        ${filters.from ? Prisma.sql`AND m.captured_at >= ${filters.from}` : Prisma.empty}
        ${filters.to ? Prisma.sql`AND m.captured_at <= ${filters.to}` : Prisma.empty}
      WINDOW w AS (PARTITION BY m.author_id ORDER BY m.captured_at, m.id)
    ), numbered AS (
      SELECT *, SUM(boundary) OVER (PARTITION BY author_id ORDER BY captured_at, id) AS n
      FROM ordered
    )
    SELECT author_id, stream_id, ROW_NUMBER() OVER (PARTITION BY author_id ORDER BY n)::int AS session_number,
      MIN(captured_at) AS start_at, MAX(captured_at) AS end_at,
      EXTRACT(EPOCH FROM MAX(captured_at) - MIN(captured_at))::int AS duration_seconds,
      COUNT(*)::int AS total_messages
    FROM numbered
    ${filters.streamId ? Prisma.sql`WHERE stream_id = ${filters.streamId}::uuid` : Prisma.empty}
    GROUP BY author_id, stream_id, n
  `;
}
