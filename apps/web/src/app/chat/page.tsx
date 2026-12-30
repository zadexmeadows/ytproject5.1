'use client';

import { FormEvent, UIEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Radio,
  UsersRound,
  ArrowDown,
  ExternalLink,
  Maximize,
  Minimize,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  ChevronDown,
  X,
} from 'lucide-react';
import { clsx } from 'clsx';
import { useRouter } from 'next/navigation';
import { DashboardShell } from '@/components/DashboardShell';
import { Button } from '@/components/Button';
import { apiFetch } from '@/lib/api';
import { useRealtime } from '@/components/RealtimeProvider';
import { ChatFeed, MessageInspector, streamColor, type ChatFeedMessage } from '@/components/ChatFeed';
import { parsePakistanDateTimeInput } from '@/lib/format';

interface MessageRow {
  id: string;
  authorId?: string | null;
  streamId: string;
  videoId: string;
  streamTitle: string | null;
  authorName: string;
  authorAvatarUrl: string | null;
  authorChannelId: string | null;
  messageText: string;
  messageType: string;
  badges: unknown;
  amount: string | null;
  currency: string | null;
  capturedAt: string;
  rawPayload: unknown;
}

interface StreamRow {
  id: string;
  videoId: string;
  title: string | null;
}

interface ChatAuthor {
  id: string;
  displayName: string;
  authorChannelId: string | null;
  avatarUrl: string | null;
}

function mergeFeed(current: MessageRow[], incoming: MessageRow[]) {
  const rows = new Map(current.map(row => [row.id, row]));
  for (const row of incoming) rows.set(row.id, row);
  return Array.from(rows.values()).sort((a, b) =>
    a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id)).slice(-250);
}

function atFeedBottom(feed: HTMLDivElement) {
  return feed.scrollHeight - feed.clientHeight - feed.scrollTop <= 1;
}

export default function ChatPage() {
  const router = useRouter();
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [streams, setStreams] = useState<StreamRow[]>([]);
  const [selected, setSelected] = useState<ChatFeedMessage | null>(null);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) return;
    function onEscape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !document.querySelector('dialog[open], .message-inspector')) setFocused(false);
    }
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
  }, [focused]);

  const [tool, setTool] = useState<'filters' | 'extract' | null>(null);
  const [livePaused, setLivePaused] = useState(false);
  // Keep the rows being read stable even when the live buffer rolls over.
  const [reading, setReading] = useState<MessageRow[] | null>(null);
  const [selectedStreamId, setSelectedStreamId] = useState('');
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const loadId = useRef(0);
  const [selectedAuthors, setSelectedAuthors] = useState<ChatAuthor[]>([]);
  const [userQuery, setUserQuery] = useState('');
  const [userResults, setUserResults] = useState<ChatAuthor[]>([]);
  const [userSearchLoading, setUserSearchLoading] = useState(false);
  const [extractFilters, setExtractFilters] = useState({
    streamId: '',
    from: '',
    to: '',
  });
  const [extractError, setExtractError] = useState('');
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const value = Number(localStorage.getItem('live.usernameWidth'));
    if (value >= 75 && value <= 210) setWidth(value);
  }, []);
  const following = useRef(true);
  const renderedMessages = useRef(messages);
  const feedScrollRef = useRef<HTMLDivElement>(null);
  const selectedAuthorIds = useMemo(
    () => new Set(selectedAuthors.map((author) => author.id)),
    [selectedAuthors],
  );
  const messageMatchesSelectedAuthors = useCallback(
    (message: MessageRow) => selectedAuthors.length === 0 || selectedAuthors.some(author =>
      author.authorChannelId
        ? author.authorChannelId === message.authorChannelId
        : !message.authorChannelId && message.authorId === author.id
    ),
    [selectedAuthors],
  );

  const matches = useCallback((m: MessageRow) =>
    (!selectedStreamId || m.streamId === selectedStreamId) && messageMatchesSelectedAuthors(m) &&
    (!search || [m.authorName, m.messageText, m.streamTitle, m.videoId]
      .some(value => value?.toLowerCase().includes(search))),
    [messageMatchesSelectedAuthors, search, selectedStreamId]);
  const unreadIds = useRef(new Set<string>());
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    unreadIds.current.clear();
    setUnread(0);
  }, [reading, matches]);
  useEffect(() => {
    if (!reading) return;
    const seen = new Set(reading.map(m => m.id));
    for (const row of messages) {
      if (!seen.has(row.id) && matches(row)) unreadIds.current.add(row.id);
    }
    setUnread(unreadIds.current.size);
  }, [reading, messages, matches]);

  const visibleMessages = useMemo(
    () => (reading ?? messages).filter(matches),
    [reading, messages, matches],
  );

  const participants = new Set(visibleMessages.map(m => m.authorChannelId || m.authorId || m.authorName).filter(Boolean)).size;
  const singleSource = streams.length === 1 && visibleMessages.every(m => m.streamId === streams[0]?.id);

  const retryTimer = useRef<number | undefined>(undefined);
  const load = useCallback(async function recover(delay = 2000) {
    window.clearTimeout(retryTimer.current);
    const request = ++loadId.current;
    const params = new URLSearchParams({ pageSize: '250' });
    if (selectedStreamId) params.set('streamId', selectedStreamId);
    try {
      const data = await apiFetch<{ messages: MessageRow[] }>(`/messages?${params}`, { cache: 'no-store' });
      if (request === loadId.current) setMessages(current => mergeFeed(current, data.messages));
    } catch {
      if (request === loadId.current) {
        retryTimer.current = window.setTimeout(() => void recover(Math.min(delay * 2, 30000)), delay);
      }
    }
  }, [selectedStreamId]);
  const onOpen = useCallback(() => {
    if (!livePaused) void load();
  }, [livePaused, load]);

  useEffect(() => {
    void apiFetch<{ streams: StreamRow[] }>('/streams').then((data) => setStreams(data.streams));
  }, []);

  useEffect(() => {
    setMessages([]);
    setLivePaused(false);
  }, [selectedStreamId]);

  useEffect(() => {
    // Fall back to HTTP if the event stream is slow to connect.
    if (!livePaused) retryTimer.current = window.setTimeout(() => void load(), 1500);
    return () => {
      ++loadId.current;
      window.clearTimeout(retryTimer.current);
    };
  }, [load, livePaused]);

  useEffect(() => {
    const query = userQuery.trim();
    if (query.length < 2) {
      setUserResults([]);
      setUserSearchLoading(false);
      return;
    }

    setUserSearchLoading(true);
    const timeout = window.setTimeout(() => {
      void apiFetch<{ users: ChatAuthor[] }>(`/users/search?q=${encodeURIComponent(query)}`)
        .then((data) => setUserResults(data.users))
        .catch(() => setUserResults([]))
        .finally(() => setUserSearchLoading(false));
    }, 250);

    return () => window.clearTimeout(timeout);
  }, [userQuery]);

  useRealtime(
    useCallback(
      (event) => {
        if (event.type === 'stream.status') {
          const data = JSON.parse(event.data) as {
            payload: {
              streamId: string;
              title?: string | null;
            };
          };

          if ('title' in data.payload) {
            setStreams((current) =>
              current.map((stream) =>
                stream.id === data.payload.streamId
                  ? { ...stream, title: data.payload.title ?? null }
                  : stream,
              ),
            );
            setMessages((current) =>
              current.map((message) =>
                message.streamId === data.payload.streamId
                  ? { ...message, streamTitle: data.payload.title ?? null }
                  : message,
              ),
            );
            setSelected((current) =>
              current && current.streamId === data.payload.streamId
                ? { ...current, streamTitle: data.payload.title ?? null }
                : current,
            );
          }
          return;
        }

        if (event.type !== 'chat.message') return;
        const data = JSON.parse(event.data) as {
          payload: MessageRow;
        };
        const message = data.payload as MessageRow;
        if (livePaused) return;
        if (selectedStreamId && message.streamId !== selectedStreamId) return;

        // WebKit may deliver scroll events after an incoming message.
        const feed = feedScrollRef.current;
        if (following.current && feed && !atFeedBottom(feed)) {
          following.current = false;
          setReading(renderedMessages.current);
        }
        setMessages((current) => mergeFeed(current, [message]));
      },
      [livePaused, selectedStreamId],
    ),
    onOpen,
  );

  useLayoutEffect(() => {
    following.current = true;
    setReading(null);
  }, [selectedStreamId]);

  const handleFeedScroll = (event: UIEvent<HTMLDivElement>) => {
    const feed = event.currentTarget;
    const atBottom = atFeedBottom(feed);
    following.current = atBottom;
    if (atBottom) setReading(null);
    else if (!reading) setReading(messages);
  };

  useLayoutEffect(() => {
    const feed = feedScrollRef.current;
    renderedMessages.current = reading ?? messages;
    if (feed && !reading && following.current) feed.scrollTop = feed.scrollHeight;
  }, [visibleMessages, reading, messages, focused]);

  useLayoutEffect(() => {
    const feed = feedScrollRef.current;
    if (!feed) return;
    let height = feed.clientHeight;
    const observer = new ResizeObserver(() => {
      if (feed.clientHeight === height) return;
      height = feed.clientHeight;
      if (following.current) feed.scrollTop = feed.scrollHeight;
      else if (feed.scrollHeight <= height) {
        following.current = true;
        setReading(null);
      }
    });
    observer.observe(feed);
    return () => observer.disconnect();
  }, []);

  const toggleDisplayPause = () => {
    setLivePaused(!livePaused);
  };

  function addSelectedAuthor(author: ChatAuthor) {
    if (selectedAuthorIds.has(author.id)) return;
    setSelectedAuthors((current) => [...current, author]);
    setUserQuery('');
    setUserResults([]);
  }

  function removeSelectedAuthor(authorId: string) {
    setSelectedAuthors((current) => current.filter((author) => author.id !== authorId));
  }

  function clearSelectedAuthors() {
    setSelectedAuthors([]);
  }

  function openPastExtract(event: FormEvent) {
    event.preventDefault();
    setExtractError('');

    if (!extractFilters.from || !extractFilters.to) {
      setExtractError('Choose both start and end time.');
      return;
    }

    const from = parsePakistanDateTimeInput(extractFilters.from);
    const to = parsePakistanDateTimeInput(extractFilters.to);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      setExtractError('Choose a valid time range.');
      return;
    }

    if (from.getTime() > to.getTime()) {
      setExtractError('Start time must be before end time.');
      return;
    }

    const params = new URLSearchParams({
      from: from.toISOString(),
      to: to.toISOString(),
    });
    if (extractFilters.streamId) params.set('streamId', extractFilters.streamId);
    router.push(`/chat/history?${params.toString()}`);
  }

  return (
    <DashboardShell hideHeader mainClassName="max-w-none px-3 py-3 sm:px-4 lg:px-5">
      <div
        data-focused={focused}
        style={width ? { '--username-width': width + 'px' } as React.CSSProperties : undefined}
        className="app-live-chat-page flex min-w-0 flex-col gap-1"
        onKeyDown={(event) => {
          if (event.key === 'Escape') setTool(null);
        }}
      >
        <div className="ledger-tools">
          <h1 className="font-semibold tracking-tight">
            {livePaused ? 'Feed paused' : 'Live Chat'}
          </h1>
          <label className="ledger-search">
            <Search size={17} aria-hidden />
            <input type="search" value={query} aria-label="Search recent messages"
              placeholder="Search messages" onChange={e => setQuery(e.target.value)} />
          </label>
          {(
            [
              {
                id: 'filters',
                label: 'Display Filters',
                Icon: SlidersHorizontal,
              },
              { id: 'extract', label: 'Past Chat Extract', Icon: Archive },
            ] as const
          ).map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              aria-controls={'chat-' + id}
              aria-label={label}
              title={label}
              aria-expanded={tool === id}
              className="chat-tool"
              onClick={() => setTool((current) => (current === id ? null : id))}
            >
              <Icon size={17} />
              <span className="hidden xl:inline">{label}</span>
              {id === 'filters' && (selectedStreamId || selectedAuthors.length > 0) ? (
                <span className="rounded-full bg-blue-600 px-1.5 text-xs text-white">
                  {Number(Boolean(selectedStreamId)) + selectedAuthors.length}
                </span>
              ) : null}
              <ChevronDown
                size={14}
                className={clsx('hidden xl:block', tool === id && 'rotate-180')}
              />
            </button>
          ))}
          <button
            type="button"
            aria-label={livePaused ? 'Resume visible feed' : 'Pause visible feed'}
            title={livePaused ? 'Resume visible feed' : 'Pause visible feed'}
            onClick={toggleDisplayPause}
            className="chat-tool shrink-0"
          >
            {livePaused ? <Play size={16} /> : <Pause size={16} />}
            <span className="hidden sm:inline">{livePaused ? 'Resume' : 'Pause'}</span>
          </button>
          <button
            type="button"
            className="chat-tool focus-toggle shrink-0"
            aria-label={focused ? 'Exit focus mode' : 'Focus mode'}
            title={focused ? 'Exit focus mode (Esc)' : 'Focus mode'}
            onClick={() => {
              setTool(null);
              setSelected(null);
              setFocused(current => !current);
            }}
          >
            {focused ? <Minimize size={17} aria-hidden /> : <Maximize size={17} aria-hidden />}
          </button>
        </div>
        <div className="ledger-streams" role="group" aria-label="Filter by stream">
          {singleSource ? (
            <div className="feed-summary">
              <Radio size={17} aria-hidden />
              <strong className="truncate">{streams[0]?.title || streams[0]?.videoId}</strong>
              <span title="Distinct participants in the visible message list">
                <UsersRound size={15} aria-hidden /> {participants} {participants === 1 ? 'participant' : 'participants'}
              </span>
            </div>
          ) : <>
          <button type="button" aria-pressed={!selectedStreamId} onClick={() => setSelectedStreamId('')}>
            All streams
          </button>
          {streams.map(s => (
            <button key={s.id} type="button" aria-pressed={selectedStreamId===s.id}
              title={s.title || s.videoId} onClick={() => setSelectedStreamId(s.id)}>
              <i aria-hidden className={streamColor(s.videoId)} />
              <span className="truncate">{s.title || s.videoId}</span>
            </button>
          ))}
          </>}
        </div>
        <div id="chat-filters" hidden={tool !== 'filters'} className="app-live-chat-controls">
          <label className="mb-3 flex items-center gap-3 text-xs">
            Username width
            <select className="rounded-md border bg-transparent px-2 py-1 dark:border-slate-700 dark:bg-slate-950"
              value={width} onChange={e => { setWidth(Number(e.target.value)); localStorage.setItem('live.usernameWidth', e.target.value); }}>
              <option value={0}>Automatic</option>
              {[80,100,120,140,160,180,200].map(n => <option key={n} value={n}>{n} px</option>)}
            </select>
          </label>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="grid min-w-0 content-start gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Stream
              </span>
              <select
                value={selectedStreamId}
                onChange={(event) => setSelectedStreamId(event.target.value)}
                className="h-10 min-w-0 w-full rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All streams</option>
                {streams.map((stream) => (
                  <option key={stream.id} value={stream.id}>
                    {stream.title ?? stream.videoId}
                  </option>
                ))}
              </select>
            </label>

            <div className="grid gap-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  Users
                </span>
                {selectedAuthors.length > 0 ? (
                  <button
                    type="button"
                    onClick={clearSelectedAuthors}
                    className="text-xs font-semibold text-blue-600 hover:text-blue-500 dark:text-blue-300"
                  >
                    Clear
                  </button>
                ) : null}
              </div>

              <div className="relative">
                <Search
                  size={15}
                  className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
                />
                <input
                  value={userQuery}
                  onChange={(event) => setUserQuery(event.target.value)}
                  aria-label="Search users to add"
                  placeholder="Search users to add"
                  className="h-10 w-full rounded-md border border-slate-300 bg-white pl-9 pr-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {userQuery.trim().length >= 2 ? (
                <div className="max-h-52 overflow-y-auto rounded-md border border-slate-200 bg-white p-1 dark:border-slate-800 dark:bg-slate-950">
                  {userSearchLoading ? (
                    <div className="px-3 py-2 text-sm text-slate-500">Searching users...</div>
                  ) : userResults.length > 0 ? (
                    userResults.map((author) => (
                      <button
                        key={author.id}
                        type="button"
                        disabled={selectedAuthorIds.has(author.id)}
                        onClick={() => addSelectedAuthor(author)}
                        className="flex w-full items-center justify-between gap-3 rounded-md px-2 py-2 text-left text-sm transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-slate-900"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <SmallAuthorAvatar author={author} />
                          <span className="truncate font-medium">{author.displayName} <small className="text-slate-400">{author.authorChannelId ? '…' + author.authorChannelId.slice(-6) : 'Unresolved'}</small></span>
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="px-3 py-2 text-sm text-slate-500">No matching users found.</div>
                  )}
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2 empty:hidden">
                {selectedAuthors.length > 0 &&
                  selectedAuthors.map((author) => (
                    <span
                      key={author.id}
                      className="inline-flex max-w-full items-center gap-2 rounded-md bg-blue-50 px-2 py-1.5 text-sm font-medium text-blue-700 dark:bg-blue-950/70 dark:text-blue-200"
                    >
                      <SmallAuthorAvatar author={author} size="sm" />
                      <span className="truncate">{author.displayName}</span>
                      <button
                        type="button"
                        aria-label={`Remove ${author.displayName}`}
                        onClick={() => removeSelectedAuthor(author.id)}
                        className="rounded-full p-0.5 hover:bg-blue-100 dark:hover:bg-blue-900"
                      >
                        <X size={13} />
                      </button>
                    </span>
                  ))}
              </div>
            </div>
          </div>
        </div>
        <div id="chat-extract" hidden={tool !== 'extract'} className="app-live-chat-controls">
          {' '}
          <form
            className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_14rem_14rem_auto] items-end"
            onSubmit={openPastExtract}
          >
            <label>
              Stream
              <select
                value={extractFilters.streamId}
                onChange={(event) =>
                  setExtractFilters((current) => ({
                    ...current,
                    streamId: event.target.value,
                  }))
                }
                className="h-10 w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="">All streams</option>
                {streams.map((stream) => (
                  <option key={stream.id} value={stream.id}>
                    {stream.title ?? stream.videoId}
                  </option>
                ))}
              </select>
            </label>
            <label>
              From (PKT)
              <input
                type="datetime-local"
                value={extractFilters.from}
                aria-label="Start time (Pakistan Standard Time)"
                onChange={(event) =>
                  setExtractFilters((current) => ({
                    ...current,
                    from: event.target.value,
                  }))
                }
                className="h-10 w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <label>
              To (PKT)
              <input
                type="datetime-local"
                value={extractFilters.to}
                aria-label="End time (Pakistan Standard Time)"
                onChange={(event) =>
                  setExtractFilters((current) => ({
                    ...current,
                    to: event.target.value,
                  }))
                }
                className="h-10 w-full min-w-0 rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <Button type="submit" className="h-10 whitespace-nowrap">
              <ExternalLink size={16} />
              Open Extract
            </Button>
            {extractError ? (
              <div className="col-span-full rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-200">
                {extractError}
              </div>
            ) : null}
          </form>
        </div>
        <ChatFeed
          title="Live Chat"
          live={!livePaused}
          showHeader={false}
          compact
          density="tight"
          messages={visibleMessages}
          onInspect={setSelected}
          bodyRef={feedScrollRef}
          onBodyScroll={handleFeedScroll}
          className={clsx("app-live-chat-feed min-h-0 flex-1 rounded-xl", (selectedStreamId || singleSource) && "single-stream")}
          bodyClassName="h-full px-3 py-3 pb-10 sm:px-4"
          emptyText={
            search ? 'No matching messages in the recent feed' : selectedAuthors.length > 0
              ? 'No live messages from selected users yet'
              : 'No messages found'
          }
          bodyOverlay={
            <>
              {reading ? (
                <button
                  type="button"
                  onClick={() => { following.current = true; setReading(null); }}
                  className="pointer-events-auto absolute bottom-4 left-1/2 inline-flex -translate-x-1/2 items-center gap-2 rounded-full border border-blue-400/30 bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-lg shadow-blue-950/40 transition hover:bg-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-300"
                >
                  <ArrowDown size={14} />
                  Latest {unread > 0 && <span className="unread-count" aria-label={unread + " unread"}>{unread}</span>}
                </button>
              ) : null}
            </>
          }
        />
        {selected ? <MessageInspector messages={visibleMessages} onSelect={setSelected} message={selected} onClose={() => setSelected(null)} /> : null}
      </div>
    </DashboardShell>
  );
}

function SmallAuthorAvatar({ author, size = 'md' }: { author: ChatAuthor; size?: 'sm' | 'md' }) {
  const className = size === 'sm' ? 'h-5 w-5' : 'h-7 w-7';
  if (author.avatarUrl) {
    return (
      <img
        src={author.avatarUrl}
        alt=""
        className={`${className} rounded-full object-cover ring-1 ring-white/10`}
      />
    );
  }

  return (
    <span
      className={`${className} inline-flex shrink-0 items-center justify-center rounded-full bg-blue-600 text-xs font-semibold text-white`}
    >
      {Array.from(author.displayName.replace(/^@/, '').trim())[0]?.toUpperCase() ?? '?'}
    </span>
  );
}
