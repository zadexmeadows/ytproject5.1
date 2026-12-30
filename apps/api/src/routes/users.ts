import { Router } from 'express';
import { Prisma, prisma, sessionWindows } from '@ytbot/db';
import { userUpdateCreateSchema } from '@ytbot/shared';
import { auditLog } from '../lib/audit';
import { ApiError, asyncHandler, validateBody } from '../lib/http';

export const usersRouter = Router();

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-57][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_GROUPED_AUTHORS = 10;
// Share in-flight reads and keep a bounded, short-lived cache of profile data.
function cached<T>(read: (ids: string[], options: UserIntelligenceOptions) => Promise<T>) {
  const entries = new Map<string, { until: number; data: Promise<T> }>();
  return (ids: string[], options: UserIntelligenceOptions) => {
    const key = JSON.stringify([ids, options.primaryAuthorId, options.streamId, options.from, options.to]);
    const hit = entries.get(key);
    if (hit && hit.until > Date.now()) return hit.data;
    if (entries.size >= 100) entries.delete(entries.keys().next().value!);
    const data = read(ids, options);
    entries.set(key, { until: Date.now() + 15000, data });
    void data.catch(() => { if (entries.get(key)?.data === data) entries.delete(key); });
    return data;
  };
}

const DEFAULT_SESSION_PAGE_SIZE = 25;
const MAX_SESSION_PAGE_SIZE = 100;
const DEFAULT_SESSION_MESSAGE_PAGE_SIZE = 200;
const MAX_SESSION_MESSAGE_PAGE_SIZE = 500;
const DEFAULT_INTELLIGENCE_MESSAGE_PAGE_SIZE = 500;
const MAX_INTELLIGENCE_MESSAGE_PAGE_SIZE = 500;
const MAX_USER_UPDATE_WATCHES = 100;

usersRouter.get(
  '/search',
  asyncHandler(async (req, res) => {
    const q = String(req.query.q ?? '').trim();
    if (!q) {
      res.json({ users: [] });
      return;
    }

    const channelId = q.match(/^(?:https?:\/\/(?:www\.|m\.)?youtube\.com\/channel\/)?(UC[\w-]{22})\/?(?:[?#].*)?$/)?.[1];
    const users = await prisma.chatAuthor.findMany({
      where: channelId ? { authorChannelId: channelId } : {
        OR: [
          { displayName: { contains: q, mode: 'insensitive' } },
          { authorChannelId: { not: null }, messages: { some: { authorName: { contains: q, mode: 'insensitive' } } } }
        ]
      },
      take: 25,
      orderBy: { lastSeenAt: 'desc' },
      include: {
        _count: { select: { messages: true } }
      }
    });

    res.json({ users });
  }),
);

usersRouter.get(
  '/updates',
  asyncHandler(async (req, res) => {
    res.json({ users: await getUserUpdateRows(req.session.user!.id) });
  }),
);

usersRouter.post(
  '/updates',
  asyncHandler(async (req, res) => {
    const input = validateBody(userUpdateCreateSchema, req.body);
    const [author, watchCount] = await Promise.all([
      prisma.chatAuthor.findUnique({
        where: { id: input.authorId },
        select: { id: true }
      }),
      prisma.userUpdateWatch.count({
        where: { userId: req.session.user!.id }
      })
    ]);

    if (!author) {
      throw new ApiError(404, 'Chat user not found', 'NOT_FOUND');
    }
    if (watchCount >= MAX_USER_UPDATE_WATCHES) {
      throw new ApiError(400, `You can follow up to ${MAX_USER_UPDATE_WATCHES} users`, 'WATCHLIST_LIMIT');
    }

    try {
      await prisma.userUpdateWatch.create({
        data: {
          userId: req.session.user!.id,
          authorId: input.authorId
        }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ApiError(409, 'User is already in Users Update', 'ALREADY_ADDED');
      }
      throw error;
    }

    await auditLog(req, 'user_update.added', {
      entityType: 'chat_author',
      entityId: input.authorId
    });

    res.status(201).json({ users: await getUserUpdateRows(req.session.user!.id) });
  }),
);

usersRouter.delete(
  '/updates/:authorId',
  asyncHandler(async (req, res) => {
    const authorId = String(req.params.authorId ?? '');
    if (!UUID_PATTERN.test(authorId)) {
      throw new ApiError(400, 'Invalid chat user ID', 'VALIDATION_ERROR');
    }

    const result = await prisma.userUpdateWatch.deleteMany({
      where: {
        userId: req.session.user!.id,
        authorId
      }
    });

    if (result.count === 0) {
      throw new ApiError(404, 'User is not in Users Update', 'NOT_FOUND');
    }

    await auditLog(req, 'user_update.removed', {
      entityType: 'chat_author',
      entityId: authorId
    });

    res.json({ users: await getUserUpdateRows(req.session.user!.id) });
  }),
);

usersRouter.get(
  '/intelligence',
  asyncHandler(async (req, res) => {
    const authorIds = parseAuthorIds(req.query.authorIds);

    if (authorIds.length === 0) {
      res.status(400).json({ error: 'Select at least one chat user', code: 'VALIDATION_ERROR' });
      return;
    }

    if (authorIds.some((authorId) => !UUID_PATTERN.test(authorId))) {
      res.status(400).json({ error: 'Invalid chat user ID', code: 'VALIDATION_ERROR' });
      return;
    }

    const streamId = typeof req.query.streamId === 'string' ? req.query.streamId : undefined;
    const from = parseOptionalDate(req.query.from);
    const to = parseOptionalDate(req.query.to);
    const primaryAuthorId = typeof req.query.primaryAuthorId === 'string' ? req.query.primaryAuthorId.trim() : authorIds[0];

    if (!primaryAuthorId || !authorIds.includes(primaryAuthorId)) {
      res.status(400).json({ error: 'Primary user must be one of the selected chat users', code: 'VALIDATION_ERROR' });
      return;
    }

    const intelligence = await getUserIntelligence(authorIds, {
      ...(streamId ? { streamId } : {}),
      from,
      to,
      primaryAuthorId
    });

    if (intelligence.authors.length === 0) {
      res.status(404).json({ error: 'Chat users not found', code: 'NOT_FOUND' });
      return;
    }

    res.json(intelligence);
  }),
);

usersRouter.get(
  '/intelligence/messages',
  asyncHandler(async (req, res) => {
    const authorIds = parseAuthorIds(req.query.authorIds);
    if (authorIds.length === 0 || authorIds.some((authorId) => !UUID_PATTERN.test(authorId))) {
      throw new ApiError(400, 'Select valid chat users', 'VALIDATION_ERROR');
    }

    const primaryAuthorId = typeof req.query.primaryAuthorId === 'string'
      ? req.query.primaryAuthorId.trim()
      : authorIds[0];
    if (!primaryAuthorId || !authorIds.includes(primaryAuthorId)) {
      throw new ApiError(400, 'Primary user must be one of the selected chat users', 'VALIDATION_ERROR');
    }

    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(
      parsePositiveInt(req.query.pageSize, DEFAULT_INTELLIGENCE_MESSAGE_PAGE_SIZE),
      MAX_INTELLIGENCE_MESSAGE_PAGE_SIZE,
    );
    const orderWindowHours = parsePositiveInt(req.query.orderWindowHours, 0);
    const orderAnchor = parseOptionalDate(req.query.orderAnchor) ?? new Date();
    const result = await getUserIntelligenceMessagePage(authorIds, {
      primaryAuthorId,
      ...(typeof req.query.streamId === 'string' ? { streamId: req.query.streamId } : {}),
      from: parseOptionalDate(req.query.from),
      to: parseOptionalDate(req.query.to),
      ...(orderWindowHours > 0 ? { orderWindowSeconds: orderWindowHours * 60 * 60 } : {}),
      orderAnchor,
      page,
      pageSize
    });

    res.json(result);
  }),
);

usersRouter.get(
  '/sessions',
  asyncHandler(async (req, res) => {
    const authorId = String(req.query.authorId ?? '').trim();
    if (!UUID_PATTERN.test(authorId)) {
      res.status(400).json({ error: 'Invalid chat user ID', code: 'VALIDATION_ERROR' });
      return;
    }

    const from = parseOptionalDate(req.query.from);
    const to = parseOptionalDate(req.query.to);
    const streamId = typeof req.query.streamId === 'string' && UUID_PATTERN.test(req.query.streamId)
      ? req.query.streamId
      : undefined;
    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(parsePositiveInt(req.query.pageSize, DEFAULT_SESSION_PAGE_SIZE), MAX_SESSION_PAGE_SIZE);
    const offset = (page - 1) * pageSize;
    const windows = sessionWindows([authorId], { from, to, streamId });
    const rows = await prisma.$queryRaw<
      Array<{
        sessionCount: number;
        sessionNumber: number;
        streamId: string;
        videoId: string;
        streamTitle: string | null;
        startAt: Date;
        endAt: Date;
        durationSeconds: number;
        totalMessages: number;
        preview: string | null;
      }>
    >`
      SELECT w.session_number AS "sessionNumber", w.stream_id AS "streamId",
        w.start_at AS "startAt", w.end_at AS "endAt", w.duration_seconds AS "durationSeconds",
        w.total_messages AS "totalMessages", s.video_id AS "videoId", s.title AS "streamTitle",
        (SELECT NULLIF(m.message_text, '') FROM chat_messages m
          WHERE m.author_id = w.author_id AND m.stream_id = w.stream_id AND m.captured_at = w.start_at
          ORDER BY m.id LIMIT 1) AS preview,
        COUNT(*) OVER ()::int AS "sessionCount"
      FROM (${windows}) w JOIN streams s ON s.id = w.stream_id
      ORDER BY w.session_number DESC LIMIT ${pageSize} OFFSET ${offset}
    `;
    const totalSessions = rows[0]?.sessionCount ?? (offset
      ? (await prisma.$queryRaw<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM (${windows}) w`)[0]?.count
      : 0);

    res.json({
      sessions: rows.map(({ sessionCount, ...session }) => session),
      totalSessions,
      page,
      pageSize
    });
  }),
);

usersRouter.get(
  '/session-messages',
  asyncHandler(async (req, res) => {
    const authorIds = parseAuthorIds(req.query.authorIds);
    if (authorIds.length === 0) {
      res.status(400).json({ error: 'Select at least one chat user', code: 'VALIDATION_ERROR' });
      return;
    }
    if (authorIds.some((authorId) => !UUID_PATTERN.test(authorId))) {
      res.status(400).json({ error: 'Invalid chat user ID', code: 'VALIDATION_ERROR' });
      return;
    }

    const from = parseRequiredDate(req.query.from);
    const to = parseRequiredDate(req.query.to);
    if (!from || !to || from.getTime() > to.getTime()) {
      res.status(400).json({ error: 'Invalid session time range', code: 'VALIDATION_ERROR' });
      return;
    }

    const streamId = typeof req.query.streamId === 'string' ? req.query.streamId.trim() : '';
    if (streamId && !UUID_PATTERN.test(streamId)) {
      res.status(400).json({ error: 'Invalid stream ID', code: 'VALIDATION_ERROR' });
      return;
    }

    const page = parsePositiveInt(req.query.page, 1);
    const pageSize = Math.min(parsePositiveInt(req.query.pageSize, DEFAULT_SESSION_MESSAGE_PAGE_SIZE), MAX_SESSION_MESSAGE_PAGE_SIZE);
    const where: Prisma.ChatMessageWhereInput = {
      authorId: { in: authorIds },
      ...(streamId ? { streamId } : {}),
      capturedAt: {
        gte: from,
        lte: to
      }
    };

    const after = parseOptionalDate(req.query.after);
    const ids = typeof req.query.ids === 'string' ? req.query.ids.split(',') : [];
    if ((req.query.after && !after) || ids.length > 100 || ids.some(id => !UUID_PATTERN.test(id))) {
      res.status(400).json({ error: 'Invalid session cursor', code: 'VALIDATION_ERROR' });
      return;
    }
    const orderBy: Prisma.ChatMessageOrderByWithRelationInput[] = [{ capturedAt: 'asc' }, { id: 'asc' }];
    if (req.query.idsOnly === '1') {
      const rows = await prisma.chatMessage.findMany({ where, orderBy, select: { id: true } });
      res.json({ ids: rows.map(row => row.id) });
      return;
    }
    const [messages, total] = await prisma.$transaction([
      prisma.chatMessage.findMany({
        where: {
          ...where,
          ...(after ? { AND: { capturedAt: { gt: after } } } : {}),
          ...(ids.length ? { id: { in: ids } } : {})
        },
        orderBy,
        skip: (page - 1) * pageSize,
        take: pageSize + 1,
        include: { stream: true, author: true }
      }),
      prisma.chatMessage.count({ where })
    ], { isolationLevel: 'RepeatableRead' });

    res.json({
      messages: messages.slice(0, pageSize),
      hasMore: messages.length > pageSize,
      total,
      page,
      pageSize
    });
  }),
);

usersRouter.get('/:authorId/summary', asyncHandler(async (req, res) => {
  const authorId = String(req.params.authorId);
  if (!UUID_PATTERN.test(authorId)) throw new ApiError(400, 'Invalid participant', 'VALIDATION_ERROR');
  const [total, watch] = await Promise.all([
    prisma.chatMessage.count({ where: { authorId, stream: { deletedAt: null } } }),
    prisma.userUpdateWatch.findFirst({ where: { authorId, userId: req.session.user!.id }, select: { id: true } })
  ]);
  res.json({ total, tracked: !!watch });
}));

const activity = cached(async ([id], options) => {
  const windows = await getPrimaryTimelineWindows(id!, options);
  if (!windows.length) return null;
  const rows = await prisma.$queryRaw<{ hour: number; count: number; days: number; stream: string }[]>`
    WITH activity AS (
      SELECT m.stream_id, m.captured_at AT TIME ZONE 'Asia/Karachi' AS local_time
      FROM chat_messages m JOIN streams s ON s.id = m.stream_id AND s.deleted_at IS NULL
      WHERE m.author_id = ${id}::uuid
        ${options.streamId ? Prisma.sql`AND m.stream_id = ${options.streamId}::uuid` : Prisma.empty}
        ${options.from ? Prisma.sql`AND m.captured_at >= ${options.from}` : Prisma.empty}
        ${options.to ? Prisma.sql`AND m.captured_at <= ${options.to}` : Prisma.empty}
    )
    SELECT EXTRACT(HOUR FROM local_time)::int AS hour, count(*)::int AS count,
      (SELECT count(DISTINCT local_time::date)::int FROM activity) AS days,
      (SELECT COALESCE(NULLIF(s.title, ''), s.video_id) FROM activity a JOIN streams s ON s.id=a.stream_id
       GROUP BY s.id ORDER BY count(*) DESC, s.id LIMIT 1) AS stream
    FROM activity GROUP BY 1 ORDER BY 2 DESC, 1
  `;
  if (!rows[0]) return null;
  const hours = Array<number>(24).fill(0);
  for (const row of rows) hours[row.hour] = row.count;
  return {
    sessions: windows.length, days: rows[0].days, hours, peak: rows[0].hour, stream: rows[0].stream,
    last: windows.at(-1)!.endAt,
    average: Math.round(windows.reduce((n,w) => n + w.endAt.getTime() - w.startAt.getTime(), 0) / windows.length / 1000)
  };
});

usersRouter.get('/:authorId/activity', asyncHandler(async (req, res) => {
  const id = String(req.params.authorId);
  const streamId = String(req.query.streamId ?? '');
  if (!UUID_PATTERN.test(id) || (streamId && !UUID_PATTERN.test(streamId))) {
    throw new ApiError(400, 'Invalid participant or stream', 'VALIDATION_ERROR');
  }
  res.json(await activity([id], {
    ...(streamId ? { streamId } : {}), from: parseOptionalDate(req.query.from), to: parseOptionalDate(req.query.to)
  }));
}));

usersRouter.get(
  '/:authorId/intelligence',
  asyncHandler(async (req, res) => {
    const authorId = String(req.params.authorId);
    if (!UUID_PATTERN.test(authorId)) {
      res.status(400).json({ error: 'Invalid chat user ID', code: 'VALIDATION_ERROR' });
      return;
    }

    const streamId = typeof req.query.streamId === 'string' ? req.query.streamId : undefined;
    const from = parseOptionalDate(req.query.from);
    const to = parseOptionalDate(req.query.to);
    const intelligence = await getUserIntelligence([authorId], {
      ...(streamId ? { streamId } : {}),
      from,
      to,
      primaryAuthorId: authorId
    });

    if (intelligence.authors.length === 0) {
      res.status(404).json({ error: 'Chat user not found', code: 'NOT_FOUND' });
      return;
    }

    res.json({
      ...intelligence,
      author: intelligence.authors[0]
    });
  }),
);

interface UserIntelligenceOptions {
  streamId?: string;
  from?: Date | null;
  to?: Date | null;
  primaryAuthorId?: string;
  orderWindowSeconds?: number;
  orderAnchor?: Date;
  page?: number;
  pageSize?: number;
}

interface TimelineWindow {
  streamId: string;
  startAt: Date;
  endAt: Date;
}

interface LatestUserSession {
  stream: string;
  authorId: string;
  startAt: Date;
  endAt: Date;
  durationSeconds: number;
  totalMessages: number;
}

async function getUserUpdateRows(userId: string) {
  const watches = await prisma.userUpdateWatch.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      author: {
        include: {
          _count: { select: { messages: true } }
        }
      }
    }
  });

  const latestSessions = await getLatestUserSessions(watches.map((watch) => watch.authorId));
  const latestByAuthor = new Map(latestSessions.map((session) => [session.authorId, session]));

  const rows = watches.map((watch) => ({
    id: watch.id,
    addedAt: watch.createdAt,
    author: watch.author,
    latestSession: latestByAuthor.get(watch.authorId) ?? null
  }));

  return rows.sort((left, right) => {
    const leftActivity = left.latestSession?.endAt.getTime() ?? Number.NEGATIVE_INFINITY;
    const rightActivity = right.latestSession?.endAt.getTime() ?? Number.NEGATIVE_INFINITY;
    if (leftActivity !== rightActivity) return rightActivity - leftActivity;
    return left.addedAt.getTime() - right.addedAt.getTime();
  });
}

async function getLatestUserSessions(authorIds: string[]) {
  if (authorIds.length === 0) return [];
  return prisma.$queryRaw<LatestUserSession[]>`
    SELECT DISTINCT ON (author_id) COALESCE(NULLIF(s.title, ''), s.video_id) AS stream, author_id AS "authorId", start_at AS "startAt", end_at AS "endAt",
      duration_seconds AS "durationSeconds", total_messages AS "totalMessages"
    FROM (${sessionWindows(authorIds)}) w JOIN streams s ON s.id = w.stream_id ORDER BY author_id, session_number DESC
  `;
}

const getUserIntelligence = cached(async (authorIds, options) => {
  const primaryAuthorId = options.primaryAuthorId ?? authorIds[0];
  if (!primaryAuthorId) {
    return {
      authors: [],
      totalMessages: 0,
      firstSeen: null,
      lastSeen: null,
      streams: []
    };
  }

  const authorOrder = new Map(authorIds.map((authorId, index) => [authorId, index]));
  const [authors, primaryWindows, aliases] = await Promise.all([
    prisma.chatAuthor.findMany({
      where: { id: { in: authorIds } },
      include: { _count: { select: { messages: true } } }
    }),
    getPrimaryTimelineWindows(primaryAuthorId, options),
    prisma.chatMessage.groupBy({
      by: ['authorId', 'authorName'],
      where: { authorId: { in: authorIds }, authorChannelId: { not: null } },
      _min: { capturedAt: true }, _max: { capturedAt: true }, _count: { id: true },
      orderBy: { _max: { capturedAt: 'desc' } }
    })
  ]);

  const orderedAuthors = authors.sort((a, b) => (authorOrder.get(a.id) ?? 0) - (authorOrder.get(b.id) ?? 0))
    .map(author => ({ ...author, aliases: aliases.filter(a => a.authorId === author.id).map(a => ({
      name: a.authorName, first: a._min.capturedAt, last: a._max.capturedAt, count: a._count.id
    })) }));

  if (primaryWindows.length === 0) {
    return {
      authors: orderedAuthors,
      totalMessages: 0,
      firstSeen: null,
      lastSeen: null,
      streams: []
    };
  }

  const firstWindow = primaryWindows[0];
  const lastWindow = primaryWindows[primaryWindows.length - 1];
  // A participant's own totals need no OR clause per session.
  const timelineWhere = authorIds.length === 1
    ? { stream: { deletedAt: null }, capturedAt: { gte: firstWindow!.startAt, lte: lastWindow!.endAt } }
    : primaryTimelineWhere(primaryWindows);
  const where: Prisma.ChatMessageWhereInput = {
    authorId: { in: authorIds },
    ...(options.streamId ? { streamId: options.streamId } : {}),
    ...timelineWhere
  };
  const streamGroups = await prisma.chatMessage.groupBy({
    by: ['streamId', 'videoId'], where,
    _count: { streamId: true },
    orderBy: { _count: { streamId: 'desc' } }
  });
  return {
    authors: orderedAuthors,
    totalMessages: streamGroups.reduce((sum, row) => sum + row._count.streamId, 0),
    firstSeen: firstWindow?.startAt ?? null,
    lastSeen: lastWindow?.endAt ?? null,
    streams: await attachStreamTitles(streamGroups)
  };
});

async function getUserIntelligenceMessagePage(authorIds: string[], options: UserIntelligenceOptions) {
  const primaryAuthorId = options.primaryAuthorId ?? authorIds[0];
  const page = options.page ?? 1;
  const pageSize = options.pageSize ?? DEFAULT_INTELLIGENCE_MESSAGE_PAGE_SIZE;
  if (!primaryAuthorId) return { messages: [], total: 0, page, pageSize };

  const windows = await getPrimaryTimelineWindows(primaryAuthorId, options);
  if (windows.length === 0) return { messages: [], total: 0, page, pageSize };

  const where: Prisma.ChatMessageWhereInput = {
    authorId: { in: authorIds },
    ...(options.streamId ? { streamId: options.streamId } : {}),
    ...primaryTimelineWhere(windows)
  };
  const authorIdSql = Prisma.join(authorIds.map((authorId) => Prisma.sql`${authorId}::uuid`));
  const timelineValues = Prisma.join(
    windows.map((window) => Prisma.sql`(${window.startAt}::timestamptz, ${window.endAt}::timestamptz, ${window.streamId}::uuid)`),
  );
  const streamClause = options.streamId ? Prisma.sql`AND stream_id = ${options.streamId}::uuid` : Prisma.sql``;
  const orderWindowSeconds = options.orderWindowSeconds ?? 0;
  const orderAnchor = options.orderAnchor ?? new Date();
  const orderedIds = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM chat_messages
    WHERE author_id IN (${authorIdSql})
      ${streamClause}
      AND EXISTS (
        SELECT 1
        FROM (VALUES ${timelineValues}) AS primary_windows(start_at, end_at, source_id)
        WHERE chat_messages.stream_id = primary_windows.source_id
          AND chat_messages.captured_at >= primary_windows.start_at
          AND chat_messages.captured_at <= primary_windows.end_at
      )
    ORDER BY
      CASE WHEN ${orderWindowSeconds} > 0
        THEN FLOOR(GREATEST(EXTRACT(EPOCH FROM (${orderAnchor}::timestamptz - captured_at)), 0) / ${orderWindowSeconds})
        ELSE 0
      END ASC,
      captured_at ASC,
      id ASC
    LIMIT ${pageSize}
    OFFSET ${(page - 1) * pageSize}
  `;
  const [messages, total] = await Promise.all([
    prisma.chatMessage.findMany({
      where: { ...where, id: { in: orderedIds.map(({ id }) => id) } },
      include: { stream: true, author: true }
    }),
    prisma.chatMessage.count({ where })
  ]);
  const positionById = new Map(orderedIds.map(({ id }, index) => [id, index]));
  messages.sort((a, b) => (positionById.get(a.id) ?? 0) - (positionById.get(b.id) ?? 0));

  return { messages, total, page, pageSize };
}

function getPrimaryTimelineWindows(id: string, options: UserIntelligenceOptions) {
  return cachedWindows([id], { ...options, primaryAuthorId: id });
}

const cachedWindows = cached(async (ids, options) => {
  return prisma.$queryRaw<TimelineWindow[]>`
    SELECT stream_id AS "streamId", start_at AS "startAt", end_at AS "endAt"
    FROM (${sessionWindows(ids, options)}) w ORDER BY session_number
  `;
});

function primaryTimelineWhere(windows: TimelineWindow[]): Pick<Prisma.ChatMessageWhereInput, 'OR'> {
  return {
    OR: windows.map((window) => ({
      streamId: window.streamId,
      capturedAt: {
        gte: window.startAt,
        lte: window.endAt
      }
    }))
  };
}

async function attachStreamTitles(streamGroups: Array<{ streamId: string; videoId: string; _count: { streamId: number } }>) {
  if (streamGroups.length === 0) return [];

  const streams = await prisma.stream.findMany({
    where: { id: { in: streamGroups.map((stream) => stream.streamId) } },
    select: { id: true, title: true }
  });
  const titleById = new Map(streams.map((stream) => [stream.id, stream.title]));

  return streamGroups.map((stream) => ({
    ...stream,
    title: titleById.get(stream.streamId) ?? null
  }));
}

function parseAuthorIds(value: unknown) {
  const raw = Array.isArray(value) ? value.join(',') : String(value ?? '');
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((authorId) => authorId.trim())
        .filter(Boolean),
    ),
  ).slice(0, MAX_GROUPED_AUTHORS);
}

function parsePositiveInt(value: unknown, fallback: number) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseOptionalDate(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseRequiredDate(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
