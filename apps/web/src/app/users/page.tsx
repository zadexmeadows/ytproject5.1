'use client';

import './profile.css';

import { FormEvent, useEffect, useRef, useState } from 'react';
import { RefreshCw, Download, Plus, Search, X, MessagesSquare, History, ExternalLink, Radio, Clock3, CalendarDays, UserRoundSearch, type LucideIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { DashboardShell } from '@/components/DashboardShell';
import { PageHeader } from '@/components/PageHeader';
import { Panel, PanelHeader } from '@/components/Panel';
import { Button } from '@/components/Button';
import { apiFetch } from '@/lib/api';
import { PAKISTAN_TIME_ZONE, SESSION_GAP_MINUTES } from '@ytbot/shared';
import { formatDate, formatNumber } from '@/lib/format';
import { useToast } from '@/components/Toast';
import { ChatFeed } from '@/components/ChatFeed';

interface ChatAuthor {
  aliases?: { name: string; first: string; last: string; count: number }[];
  id: string;
  displayName: string;
  authorChannelId: string | null;
  avatarUrl: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  _count: { messages: number };
}

interface Intelligence {
  authors: ChatAuthor[];
  totalMessages: number;
  firstSeen: string | null;
  lastSeen: string | null;
  messages: Array<{
    id: string;
    authorName: string;
    authorAvatarUrl?: string | null;
    authorChannelId?: string | null;
    messageText: string;
    messageType?: string | null;
    badges?: unknown;
    amount?: string | number | null;
    currency?: string | null;
    capturedAt: string;
    rawPayload?: unknown;
    author: Pick<ChatAuthor, 'id' | 'displayName' | 'authorChannelId' | 'avatarUrl'> | null;
    stream: { title: string | null; videoId: string };
  }>;
  streams: Array<{ streamId: string; videoId: string; title: string | null; _count: { streamId: number } }>;
}

type ChatMessage = Intelligence['messages'][number];
type ViewMode = 'profile' | 'messages' | 'sessions';

interface ConversationSession {
  sessionNumber: number;
  streamId: string;
  videoId: string;
  streamTitle: string | null;
  startAt: string;
  endAt: string;
  // Participant replies can follow the primary user's last message without extending the gap.
  messagesThrough?: string;
  durationSeconds: number;
  totalMessages: number;
  preview: string | null;
}

const TIME_FILTERS = [
  { value: '6h', label: 'Past 6 hours', hours: 6 },
  { value: '12h', label: 'Past 12 hours', hours: 12 },
  { value: '24h', label: 'Past 24 hours', hours: 24 },
  { value: '3d', label: 'Past 3 days', hours: 72 },
  { value: '7d', label: 'Past 7 days', hours: 168 },
  { value: 'all', label: 'All time' }
] as const;

const SESSION_GAP_MS = SESSION_GAP_MINUTES * 60 * 1000;
const SESSION_PAGE_SIZE = 25;
const SESSION_MESSAGE_PAGE_SIZE = 200;
const INTELLIGENCE_MESSAGE_PAGE_SIZE = 500;

type TimeFilterValue = (typeof TIME_FILTERS)[number]['value'];

export default function UsersPage() {
  return (
    <DashboardShell>
      <UsersContent />
    </DashboardShell>
  );
}

function UsersContent() {
  const router = useRouter();
  const { pushToast } = useToast();
  const inputRef = useRef<HTMLInputElement>(null);
  const openedLinkedUser = useRef(false);
  const intelligenceOrderAnchor = useRef(getNextOrderWindowAnchor('24h'));
  const [displayOrderAnchor, setDisplayOrderAnchor] = useState(intelligenceOrderAnchor.current);
  const [q, setQ] = useState('');
  const [users, setUsers] = useState<ChatAuthor[]>([]);
  const [selectedUsers, setSelectedUsers] = useState<ChatAuthor[]>([]);
  const [intel, setIntel] = useState<Intelligence | null>(null);
  const [availableStreams, setAvailableStreams] = useState<Intelligence['streams']>([]);
  const [timeFilter, setTimeFilter] = useState<TimeFilterValue>('all');
  const [orderFilter, setOrderFilter] = useState<TimeFilterValue>('24h');
  const [streamFilter, setStreamFilter] = useState('');
  const [messagePage, setMessagePage] = useState(1);
  const [messageTotal, setMessageTotal] = useState(0);
  const [loadingIntelligenceMessages, setLoadingIntelligenceMessages] = useState(false);
  const [loadingMoreIntelligenceMessages, setLoadingMoreIntelligenceMessages] = useState(false);
  const [view, setView] = useState<ViewMode>('profile');
  const [showResults, setShowResults] = useState(false);
  const [searching, setSearching] = useState(false);
  const [loadingIntel, setLoadingIntel] = useState(false);
  const [sessions, setSessions] = useState<ConversationSession[]>([]);
  const [sessionsTotal, setSessionsTotal] = useState(0);
  const [sessionsPage, setSessionsPage] = useState(1);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [openSession, setOpenSession] = useState<ConversationSession | null>(null);
  const [sessionMessages, setSessionMessages] = useState<ChatMessage[]>([]);
  const [sessionMessageTotal, setSessionMessageTotal] = useState(0);
  const [sessionMessagePage, setSessionMessagePage] = useState(1);
  const [loadingSessionMessages, setLoadingSessionMessages] = useState(false);
  const [sessionSuperseded, setSessionSuperseded] = useState(false);
  const [refreshUntil, setRefreshUntil] = useState(0);
  const latestSession = view === 'sessions' && openSession === sessions[0] && !sessionSuperseded
    ? openSession : null;
  const canRefreshSession = Boolean(latestSession) && Date.now() < refreshUntil;
  const sessionRequest = useRef(0);
  const [focusHost, setFocusHost] = useState<HTMLSpanElement | null>(null);
  const [groupSummary, setGroupSummary] = useState<HTMLDivElement | null>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const [sessionParticipants, setSessionParticipants] = useState<ChatAuthor[]>([]);
  const [sessionQ, setSessionQ] = useState('');
  const [sessionUserResults, setSessionUserResults] = useState<ChatAuthor[]>([]);
  const [searchingSessionUsers, setSearchingSessionUsers] = useState(false);
  const [exportingUsers, setExportingUsers] = useState(false);
  const [exportingSession, setExportingSession] = useState(false);

  const primaryUser = selectedUsers[0] ?? null;

  useEffect(() => {
    if (openedLinkedUser.current) return;
    openedLinkedUser.current = true;

    const authorId = new URLSearchParams(window.location.search).get('authorId')?.trim();
    if (!authorId) return;

    setLoadingIntel(true);
    const requestedView = new URLSearchParams(window.location.search).get('view');
    apiFetch<Intelligence>(`/users/${encodeURIComponent(authorId)}/intelligence`)
      .then(async (data) => {
        setSelectedUsers(data.authors);
        if (requestedView === 'sessions') {
          setView('sessions');
          await loadSessions(data.authors[0] ?? null, 'all', 1, false);
        }
        setAvailableStreams(data.streams);
        setIntel({ ...data, messages: [] });
      })
      .catch(() => pushToast('Could not open this user’s conversations', 'error'))
      .finally(() => setLoadingIntel(false));
  }, [pushToast]);

  async function search(event: FormEvent) {
    event.preventDefault();
    setSearching(true);
    try {
      const data = await apiFetch<{ users: ChatAuthor[] }>(`/users/search?q=${encodeURIComponent(q)}`);
      setUsers(data.users);
      setShowResults(true);
    } catch {
      pushToast('Could not search users', 'error');
    } finally {
      setSearching(false);
    }
  }

  async function loadAuthors(
    nextUsers: ChatAuthor[],
    nextTimeFilter = timeFilter,
    requestedStreamId = streamFilter,
    nextOrderFilter = orderFilter,
    includeMessages = view === 'messages',
  ) {
    intelligenceOrderAnchor.current = getNextOrderWindowAnchor(nextOrderFilter);
    setDisplayOrderAnchor(intelligenceOrderAnchor.current);
    if (nextUsers.length === 0) {
      setIntel(null);
      setAvailableStreams([]);
      setMessageTotal(0);
      setMessagePage(1);
      return;
    }

    setLoadingIntel(true);
    try {
      const primary = nextUsers[0];
      if (!primary) return;
      const authorIds = nextUsers.map((user) => user.id).join(',');
      const params = new URLSearchParams({ authorIds, primaryAuthorId: primary.id });
      const from = getTimeFilterStart(nextTimeFilter);
      if (from) params.set('from', from);

      const allData = await apiFetch<Intelligence>(`/users/intelligence?${params.toString()}`);
      setAvailableStreams(allData.streams);
      const effectiveStreamId = requestedStreamId && allData.streams.some((stream) => stream.streamId === requestedStreamId)
        ? requestedStreamId
        : '';
      setStreamFilter(effectiveStreamId);
      const data = effectiveStreamId
        ? await apiFetch<Intelligence>(`/users/intelligence?${new URLSearchParams({
            ...Object.fromEntries(params.entries()),
            streamId: effectiveStreamId
          }).toString()}`)
        : allData;
      setIntel({ ...data, messages: [] });
      if (includeMessages) {
        await loadIntelligenceMessagePage(nextUsers, nextTimeFilter, nextOrderFilter, effectiveStreamId, 1, false);
      } else {
        setMessagePage(1);
        setMessageTotal(0);
      }
    } catch {
      pushToast('Could not load user intelligence', 'error');
    } finally {
      setLoadingIntel(false);
    }
  }

  async function loadIntelligenceMessagePage(
    authors: ChatAuthor[],
    nextTimeFilter: TimeFilterValue,
    nextOrderFilter: TimeFilterValue,
    nextStreamId: string,
    page: number,
    append: boolean
  ) {
    const primary = authors[0];
    if (!primary) return;

    const from = getTimeFilterStart(nextTimeFilter);
    const orderWindow = TIME_FILTERS.find((option) => option.value === nextOrderFilter);
    const orderWindowHours = orderWindow && 'hours' in orderWindow ? orderWindow.hours : 0;
    const params = new URLSearchParams({
      authorIds: authors.map((author) => author.id).join(','),
      primaryAuthorId: primary.id,
      page: String(page),
      pageSize: String(INTELLIGENCE_MESSAGE_PAGE_SIZE),
      orderWindowHours: String(orderWindowHours),
      orderAnchor: intelligenceOrderAnchor.current
    });
    if (from) params.set('from', from);
    if (nextStreamId) params.set('streamId', nextStreamId);

    if (append) setLoadingMoreIntelligenceMessages(true);
    else setLoadingIntelligenceMessages(true);
    try {
      const data = await apiFetch<{
        messages: ChatMessage[];
        total: number;
        page: number;
        pageSize: number;
      }>(`/users/intelligence/messages?${params.toString()}`);
      setIntel((current) => current
        ? { ...current, messages: append ? [...current.messages, ...data.messages] : data.messages }
        : current);
      setMessageTotal(data.total);
      setMessagePage(data.page);
    } catch {
      pushToast('Could not load intelligence messages', 'error');
    } finally {
      setLoadingIntelligenceMessages(false);
      setLoadingMoreIntelligenceMessages(false);
    }
  }

  async function loadSessions(
    author: ChatAuthor | null = primaryUser,
    nextTimeFilter = timeFilter,
    page = 1,
    append = false,
    nextStreamId = streamFilter,
  ) {
    if (!author) {
      setSessions([]);
      setSessionsTotal(0);
      closeSession();
      return;
    }

    setLoadingSessions(true);
    try {
      const params = new URLSearchParams({
        authorId: author.id,
        page: String(page),
        pageSize: String(SESSION_PAGE_SIZE)
      });
      const from = getTimeFilterStart(nextTimeFilter);
      if (from) params.set('from', from);
      if (nextStreamId) params.set('streamId', nextStreamId);

      const data = await apiFetch<{
        sessions: ConversationSession[];
        totalSessions: number;
        page: number;
        pageSize: number;
      }>(`/users/sessions?${params.toString()}`);

      setSessions((current) => (append ? [...current, ...data.sessions] : data.sessions));
      setSessionsTotal(data.totalSessions);
      setSessionsPage(page);
      if (!append) {
        closeSession();
        setSessionMessages([]);
        setSessionMessageTotal(0);
        setSessionParticipants([]);
      }
    } catch {
      pushToast('Could not load conversation sessions', 'error');
    } finally {
      setLoadingSessions(false);
    }
  }

  useEffect(() => {
    if (!latestSession || !primaryUser) return;
    let cancelled = false;
    let timer: number;
    let retryDelay = 3000;

    // A new primary message may have extended the gap since the last manual refresh.
    // Recheck only the boundary, leaving the displayed messages untouched.
    async function checkExpiry(session: ConversationSession, authorId: string) {
      setRefreshUntil(0);
      try {
        const updated = await refreshSessionBounds(session, authorId);
        if (cancelled || !updated) return;
        schedule(updated);
      } catch {
        if (cancelled) return;
        timer = window.setTimeout(() => void checkExpiry(session, authorId), retryDelay);
        retryDelay = Math.min(retryDelay * 2, 60000);
      }
    }

    const authorId = primaryUser.id;
    function schedule(session: ConversationSession) {
      retryDelay = 3000;
      const deadline = Date.parse(session.endAt) + SESSION_GAP_MS;
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      setRefreshUntil(deadline);
      timer = window.setTimeout(() => void checkExpiry(session, authorId), remaining);
    }

    if (Date.parse(latestSession.endAt) + SESSION_GAP_MS > Date.now()) {
      schedule(latestSession);
    } else {
      void checkExpiry(latestSession, authorId);
    }
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [latestSession, primaryUser, streamFilter]);

  function closeSession() {
    setRefreshUntil(0);
    sessionRequest.current++;
    setLoadingSessionMessages(false);
    setOpenSession(null);
  }

  async function refreshSessionBounds(session: ConversationSession, authorId: string) {
    // Anchor the server's grouping at the original start, even for a rolling date filter.
    const params = new URLSearchParams({ authorId, from: session.startAt, pageSize: '1' });
    // A newer session on another stream also supersedes this one.
    const result = await apiFetch<{ sessions: ConversationSession[] }>(
      '/users/sessions?' + params.toString(), { cache: 'no-store' }
    );
    const match = result.sessions[0];
    if (!match || match.streamId !== session.streamId || match.startAt !== session.startAt) return null;
    return { ...match, sessionNumber: session.sessionNumber };
  }

  async function loadSessionMessages(
    session: ConversationSession | null = openSession,
    participants = sessionParticipants,
    page = 1,
    append = false,
    refresh = false,
  ) {
    if (!primaryUser || !session || (refresh && (!canRefreshSession || Date.now() >= refreshUntil))) return;

    const snapshotTime = Date.now();
    const request = ++sessionRequest.current;
    setLoadingSessionMessages(true);
    try {
      const current = refresh ? await refreshSessionBounds(session, primaryUser.id) : session;
      if (request !== sessionRequest.current) return;
      if (!current) {
        setSessionSuperseded(true);
        return;
      }
      if (refresh && Date.parse(current.endAt) + SESSION_GAP_MS <= Date.now()) {
        setRefreshUntil(0);
        return;
      }
      // Freeze the same inclusive cutoff for every page and for subsequent participant changes.
      if (refresh) {
        current.messagesThrough = new Date(Math.max(snapshotTime, Date.parse(current.endAt))).toISOString();
      }
      const authorIds = uniqueAuthors([primaryUser, ...participants]).map((user) => user.id).join(',');
      const params = new URLSearchParams({
        authorIds,
        streamId: current.streamId,
        from: current.startAt,
        to: current.messagesThrough ?? current.endAt,
        pageSize: String(SESSION_MESSAGE_PAGE_SIZE)
      });
      const messages: ChatMessage[] = [];
      if (refresh) params.set("after", session.messagesThrough ?? session.endAt);
      let total = 0;
      // Refresh through the last page so the newest messages are visible in long sessions.
      for (;;) {
        params.set('page', String(page));
        const data = await apiFetch<{ messages: ChatMessage[]; total: number; hasMore: boolean }>(
          '/users/session-messages?' + params.toString(), { cache: 'no-store' }
        );
        if (request !== sessionRequest.current) return;
        messages.push(...data.messages);
        total = data.total;
        if (!refresh || !data.hasMore) break;
        page++;
      }
      const merged = new Map((refresh || append ? sessionMessages : []).map(row => [row.id, row]));
      for (const row of messages) merged.set(row.id, row);
      // A delayed journal write can arrive behind the cutoff. Reconcile IDs only on a count mismatch.
      if (refresh && total !== sessionMessageTotal + messages.length) {
        params.delete('after');
        params.set('page', '1');
        const index = await apiFetch<{ ids: string[] }>('/users/session-messages?' + params + '&idsOnly=1');
        if (request !== sessionRequest.current) return;
        const missing = index.ids.filter(id => !merged.has(id));
        for (let i = 0; i < missing.length; i += 100) {
          params.set('ids', missing.slice(i, i + 100).join(','));
          const batch = await apiFetch<{ messages: ChatMessage[] }>('/users/session-messages?' + params);
          if (request !== sessionRequest.current) return;
          for (const row of batch.messages) merged.set(row.id, row);
        }
        total = index.ids.length;
        const valid = new Set(index.ids);
        for (const id of merged.keys()) if (!valid.has(id)) merged.delete(id);
      }
      setSessionMessages(Array.from(merged.values()).sort((a, b) =>
        a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id)));
      setSessionMessageTotal(total);
      if (!refresh) setSessionMessagePage(page);
      if (refresh) {
        setOpenSession(current);
        setSessions(previous => previous.map(item => item === session ? current : item));
        const added = total - sessionMessageTotal;
        pushToast(added > 0 ? added + (added === 1 ? ' new message' : ' new messages') : 'Session up to date', 'success');
        const timeline = timelineRef.current;
        if (timeline && timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 40) {
          requestAnimationFrame(() => { timeline.scrollTop = timeline.scrollHeight; });
        }
      }
    } catch {
      if (request === sessionRequest.current) {
        pushToast(refresh ? 'Could not refresh this session' : 'Could not load session messages', 'error');
      }
    } finally {
      if (request === sessionRequest.current) setLoadingSessionMessages(false);
    }
  }

  async function addAuthor(user: ChatAuthor) {
    if (selectedUsers.some((selectedUser) => selectedUser.id === user.id)) {
      pushToast('User is already in the combined view');
      return;
    }
    if (selectedUsers.length >= 10) {
      pushToast('You can combine up to 10 users', 'error');
      return;
    }

    closeSession();
    setView('profile');
    const nextUsers = [...selectedUsers, user];
    setSelectedUsers(nextUsers);
    setUsers([]);
    setShowResults(false);
    setQ('');
    if (selectedUsers.length === 0) {
      setTimeFilter('all');
      setOrderFilter('24h');
      setStreamFilter('');
      await loadAuthors(nextUsers, 'all', '', '24h', false);
      return;
    }
    await loadAuthors(nextUsers, timeFilter, streamFilter, orderFilter, false);
  }

  async function removeAuthor(authorId: string) {
    const nextUsers = selectedUsers.filter((user) => user.id !== authorId);
    setSelectedUsers(nextUsers);
    await loadAuthors(nextUsers);
    if (view === 'sessions') await loadSessions(nextUsers[0] ?? null, timeFilter, 1, false);
  }

  async function clearAuthors() {
    setSelectedUsers([]);
    setIntel(null);
    setSessions([]);
    setSessionsTotal(0);
    closeSession();
    setSessionMessages([]);
    setSessionParticipants([]);
  }

  async function changeTimeFilter(nextTimeFilter: TimeFilterValue) {
    setTimeFilter(nextTimeFilter);
    await loadAuthors(selectedUsers, nextTimeFilter, streamFilter, orderFilter);
    if (view === 'sessions') await loadSessions(primaryUser, nextTimeFilter, 1, false);
  }

  async function changeOrderFilter(nextOrderFilter: TimeFilterValue) {
    intelligenceOrderAnchor.current = getNextOrderWindowAnchor(nextOrderFilter);
    setDisplayOrderAnchor(intelligenceOrderAnchor.current);
    setOrderFilter(nextOrderFilter);
    await loadIntelligenceMessagePage(selectedUsers, timeFilter, nextOrderFilter, streamFilter, 1, false);
  }

  async function changeStreamFilter(nextStreamId: string) {
    setStreamFilter(nextStreamId);
    await loadAuthors(selectedUsers, timeFilter, nextStreamId, orderFilter);
    if (view === 'sessions') await loadSessions(primaryUser, timeFilter, 1, false, nextStreamId);
  }

  async function loadMoreIntelligenceMessages() {
    await loadIntelligenceMessagePage(selectedUsers, timeFilter, orderFilter, streamFilter, messagePage + 1, true);
  }

  async function changeView(nextView: ViewMode) {
    if (view === nextView) return;
    closeSession();
    setView(nextView);
    if (nextView === 'messages') await changeOrderFilter(orderFilter);
    if (nextView === 'sessions') await loadSessions(primaryUser, timeFilter, 1, false);
  }

  async function openConversationSession(session: ConversationSession) {
    const initialParticipants = selectedUsers.slice(1);
    setSessionMessages([]);
    setSessionMessageTotal(0);
    setRefreshUntil(0);
    setSessionSuperseded(false);
    setOpenSession(session);
    setSessionParticipants(initialParticipants);
    setSessionUserResults([]);
    setSessionQ('');
    await loadSessionMessages(session, initialParticipants, 1, false);
  }

  function openFullChat(session: ConversationSession) {
    const params = new URLSearchParams({
      streamId: session.streamId,
      from: session.startAt,
      to: session.messagesThrough ?? session.endAt
    });
    router.push(`/chat/history?${params.toString()}`);
  }

  async function loadMoreSessions() {
    await loadSessions(primaryUser, timeFilter, sessionsPage + 1, true);
  }

  async function loadMoreSessionMessages() {
    await loadSessionMessages(openSession, sessionParticipants, sessionMessagePage + 1, true);
  }

  async function searchSessionUsers(event: FormEvent) {
    event.preventDefault();
    const query = sessionQ.trim();
    if (!query || !primaryUser) return;

    setSearchingSessionUsers(true);
    try {
      const data = await apiFetch<{ users: ChatAuthor[] }>(`/users/search?q=${encodeURIComponent(query)}`);
      const alreadySelected = new Set([primaryUser.id, ...sessionParticipants.map((user) => user.id)]);
      setSessionUserResults(data.users.filter((user) => !alreadySelected.has(user.id)));
    } catch {
      pushToast('Could not search users', 'error');
    } finally {
      setSearchingSessionUsers(false);
    }
  }

  async function addSessionParticipant(user: ChatAuthor) {
    if (!openSession || !primaryUser) return;
    if (user.id === primaryUser.id || sessionParticipants.some((participant) => participant.id === user.id)) return;
    if (sessionParticipants.length >= 9) {
      pushToast('A session PDF can include up to 10 users', 'error');
      return;
    }

    const nextParticipants = [...sessionParticipants, user];
    setSessionParticipants(nextParticipants);
    setSessionUserResults([]);
    setSessionQ('');
    await loadSessionMessages(openSession, nextParticipants, 1, false);
  }

  async function removeSessionParticipant(authorId: string) {
    if (!openSession) return;
    const nextParticipants = sessionParticipants.filter((participant) => participant.id !== authorId);
    setSessionParticipants(nextParticipants);
    await loadSessionMessages(openSession, nextParticipants, 1, false);
  }

  async function exportUser() {
    const primary = selectedUsers[0];
    if (!intel || selectedUsers.length === 0 || !primary) return;

    const from = getTimeFilterStart(timeFilter);
    setExportingUsers(true);
    try {
      await apiFetch('/exports', {
        method: 'POST',
        body: JSON.stringify({
          format: 'PDF',
          type: 'USER_CHAT',
          filters: {
            authorIds: selectedUsers.map((user) => user.id),
            timelineAuthorId: primary.id,
            ...(streamFilter ? { streamId: streamFilter } : {}),
            ...(from ? { from } : {})
          }
        })
      });
      pushToast(`${selectedUsers.length > 1 ? 'Combined user' : 'User'} PDF queued`, 'success');
    } catch (error) {
      pushToast(error instanceof Error ? error.message : 'Could not queue user PDF', 'error');
    } finally {
      setExportingUsers(false);
    }
  }

  async function exportConversationSession() {
    if (!primaryUser || !openSession) return;

    const participants = uniqueAuthors([primaryUser, ...sessionParticipants]);
    setExportingSession(true);
    try {
      await apiFetch('/exports', {
        method: 'POST',
        body: JSON.stringify({
          format: 'PDF',
          type: 'USER_CHAT',
          filters: {
            authorIds: participants.map((user) => user.id),
            streamId: openSession.streamId,
            from: openSession.startAt,
            to: openSession.messagesThrough ?? openSession.endAt
          }
        })
      });
      pushToast(`Session ${openSession.sessionNumber} PDF queued`, 'success');
    } catch (error) {
      pushToast(error instanceof Error ? error.message : 'Could not queue session PDF', 'error');
    } finally {
      setExportingSession(false);
    }
  }

  const sessionRefresh = canRefreshSession && (
      <Button
        type="button"
        variant="secondary"
        className="ml-auto h-8 px-2 text-xs"
        disabled={loadingSessionMessages}
        onClick={() => void loadSessionMessages(openSession, sessionParticipants, 1, false, true)}
      >
        <RefreshCw size={14} className={loadingSessionMessages ? 'animate-spin' : undefined} />
        Refresh
      </Button>
    );

  const onlyStream = availableStreams.length === 1 ? availableStreams[0] : undefined;
  const messageStream = streamFilter
    ? availableStreams.find(stream => stream.streamId === streamFilter)
    : onlyStream;
  const hasMoreSessions = sessions.length < sessionsTotal;
  const hasMoreSessionMessages = sessionMessages.length < sessionMessageTotal;
  const hasMoreIntelligenceMessages = Boolean(intel && intel.messages.length < messageTotal);
  const selectedOrderWindow = TIME_FILTERS.find((option) => option.value === orderFilter);
  const orderWindowHours = selectedOrderWindow && 'hours' in selectedOrderWindow ? selectedOrderWindow.hours : 0;

  return (
    <>
    <div className="intel-page">
      <PageHeader title="User Intelligence" action={
        <form onSubmit={search} className="intel-search" onKeyDown={event => {
          if (event.key === 'Escape') setShowResults(false);
        }}>
          <Search size={16} aria-hidden />
          <input ref={inputRef} type="search" value={q} aria-label="Search users"
            placeholder="Name, previous name, channel ID or URL"
            onChange={e => { setQ(e.target.value); setShowResults(false); }} />
          <button disabled={searching} type="submit">{searching ? 'Searching…' : 'Search'}</button>
        </form>
      } />
      {showResults && (
        <section className="intel-results" aria-label="Search results">
          <div className="flex items-center justify-between px-4 py-2 text-xs font-semibold">
            <span>{users.length ? `Search results · ${users.length}` : 'No matches. Try another name or channel ID.'}</span>
            <button aria-label="Close results" className="intel-icon" onClick={() => setShowResults(false)}><X size={15} /></button>
          </div>
          {users.map(user => {
            const added = selectedUsers.some(person => person.id === user.id);
            return (
              <button key={user.id} className="intel-result" disabled={added} onClick={() => void addAuthor(user)}>
                <ProfileAvatar user={user} />
                <span className="min-w-0 flex-1 text-left">
                  <bdi className="block truncate text-sm font-semibold">{user.displayName}</bdi>
                  <span className="intel-muted block truncate text-xs">{user.authorChannelId || 'Channel ID unavailable'} · {formatNumber(user._count.messages)} messages</span>
                </span>
                {added ? 'Added' : <><Plus size={15} /> Add</>}
              </button>
            );
          })}
        </section>
      )}
      {!primaryUser ? (
        <section className="intel-empty">
          <span className="intel-mark"><UserRoundSearch size={28} /></span>
          <h2>{loadingIntel ? 'Opening profile…' : 'Find a chat participant'}</h2>
          {!loadingIntel && <>
            <p>Search saved messages by participant name or channel ID to see a profile, message history and conversation sessions.</p>
            <button onClick={() => inputRef.current?.focus()}><Search size={15} /> Search users</button>
          </>}
        </section>
      ) : (
        <>
          <section className="intel-profile" aria-label="Participant profile" aria-busy={loadingIntel}>
            <div className="intel-identity">
              <div className="min-w-0 flex-1">
                {selectedUsers.map((user, index) => {
                  const author = intel?.authors.find(a => a.id === user.id) ?? user;
                  return (
                    <div className="intel-person" key={author.id}>
                      <ProfileAvatar user={author} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="min-w-0 break-words text-lg font-semibold tracking-tight"><bdi>{author.displayName}</bdi></h2>
                          {index === 0 && selectedUsers.length > 1 && <span className="intel-primary">Primary</span>}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                          {author.authorChannelId ? (
                            <a className="intel-link" href={'https://www.youtube.com/channel/' + encodeURIComponent(author.authorChannelId)} target="_blank" rel="noreferrer" title="Open YouTube channel">
                              <span className="break-all font-mono">{author.authorChannelId}</span><ExternalLink size={12} />
                            </a>
                          ) : <span className="intel-muted">Channel ID unavailable</span>}
                        </div>
                        {!!author.aliases?.length && (
                          <details className="intel-aliases">
                            <summary>Username history · {author.aliases.length}</summary>
                            <div className="intel-muted py-1">Across all saved messages</div>
                            {author.aliases.map(alias => (
                              <div key={alias.name} className="flex flex-wrap items-center gap-x-3 py-1">
                                <bdi className="font-semibold">{alias.name}</bdi>
                                <span>{formatNumber(alias.count)} messages</span>
                                <span className="intel-muted">{formatDate(alias.first)} – {formatDate(alias.last)}</span>
                              </div>
                            ))}
                          </details>
                        )}
                      </div>
                      <button className="intel-icon" title="Remove user" aria-label={'Remove ' + user.displayName} onClick={() => void removeAuthor(user.id)}><X size={15} /></button>
                    </div>
                  );
                })}
                {selectedUsers.length > 1 && <p className="intel-muted mt-2 text-xs">Other participants appear only during the primary user’s sessions.</p>}
              </div>
              <div className="intel-actions">
                {selectedUsers.length > 1 && <button onClick={() => void clearAuthors()}>Clear all</button>}
                <button onClick={() => { setQ(''); setShowResults(false); inputRef.current?.focus(); }}><Plus size={15} /> Add user</button>
                <button disabled={!intel || loadingIntel || exportingUsers} onClick={() => void exportUser()}>
                  <Download size={15} /> {exportingUsers ? 'Queuing…' : 'Export PDF'}
                </button>
              </div>
            </div>
            {intel ? (
              <div className="intel-stats">
                <ProfileStat icon={MessagesSquare} label="Total messages" value={formatNumber(intel.totalMessages)} />
                <ProfileStat icon={Radio} label="Streams" value={formatNumber(intel.streams.length)} />
                <ProfileStat icon={CalendarDays} label="First seen" value={formatProfileDateTime(intel.firstSeen)} title={intel.firstSeen ? formatDate(intel.firstSeen) : undefined} />
                <ProfileStat icon={Clock3} label="Last seen" value={formatProfileDateTime(intel.lastSeen)} title={intel.lastSeen ? formatDate(intel.lastSeen) : undefined} />
              </div>
            ) : <div role="status" className="intel-muted px-5 py-3 text-sm">{loadingIntel ? 'Loading activity…' : 'Activity unavailable'}</div>}
          </section>
          <div className="intel-tools">
            {view === 'messages' && <span ref={setFocusHost} />}
            <div className="intel-switch" role="group" aria-label="Profile view">
              <button aria-pressed={view === 'profile'} onClick={() => void changeView('profile')}><UserRoundSearch size={15} /> Profile</button>
              <button disabled={loadingIntel} aria-pressed={view === 'messages'} onClick={() => void changeView('messages')}><MessagesSquare size={15} /> Messages</button>
              <button aria-pressed={view === 'sessions'} onClick={() => void changeView('sessions')}><History size={15} /> Conversation Sessions</button>
            </div>
            <div className="intel-filters">
              <label>Time range
                <select value={timeFilter} disabled={loadingIntel} onChange={e => void changeTimeFilter(e.target.value as TimeFilterValue)}>
                  {TIME_FILTERS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
              </label>
              {view === 'messages' && <label title="Newest group first, oldest message first within each group">Group by
                <select value={orderFilter} disabled={loadingIntelligenceMessages} onChange={e => void changeOrderFilter(e.target.value as TimeFilterValue)}>
                  {TIME_FILTERS.map(option => <option key={option.value} value={option.value}>{option.value === 'all' ? 'Calendar date' : option.label.replace('Past ', '')}</option>)}
                </select>
              </label>}
              <label>Stream
                <select id="intelligence-stream-filter" value={streamFilter} disabled={!availableStreams.length || loadingIntel} onChange={e => void changeStreamFilter(e.target.value)}>
                  <option value="">{onlyStream ? onlyStream.title || onlyStream.videoId : 'All streams'}</option>
                  {(!onlyStream || streamFilter) && availableStreams.map(stream => <option key={stream.streamId} value={stream.streamId}>{stream.title || stream.videoId} · {formatNumber(stream._count.streamId)} messages</option>)}
                </select>
              </label>
            </div>
          </div>
          {view === 'profile' && primaryUser && !loadingIntel && (
            <Activity key={[primaryUser.id, timeFilter, streamFilter].join('/')} user={primaryUser}
              time={timeFilter} streamId={streamFilter} />
          )}
          {view !== 'profile' && <div className="intel-content space-y-4">
          {view === 'messages' ? (
            <>
              <div className="space-y-4 xl:col-span-2">
              <div className="space-y-1 text-xs intel-muted">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{selectedUsers.length > 1 ? 'Combined Messages' : 'Messages'}</h2>
                <p>{intel ? `${formatNumber(intel.messages.length)} of ${formatNumber(messageTotal)} · ${orderFilter === 'all' ? 'Calendar date' : getTimeFilterLabel(orderFilter).replace('Past ', '') + ' groups'} · newest group first` : undefined}</p>
                <div ref={setGroupSummary} />
              </div>
              {hasMoreIntelligenceMessages ? (
                <div className="flex justify-center">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => void loadMoreIntelligenceMessages()}
                    disabled={loadingMoreIntelligenceMessages || loadingIntelligenceMessages}
                  >
                    {loadingMoreIntelligenceMessages ? 'Loading messages…' : `Load more messages (${formatNumber(messageTotal - (intel?.messages.length ?? 0))} remaining)`}
                  </Button>
                </div>
              ) : null}
              </div>
            </>
          ) : openSession ? (
            <>
              <div className="xl:col-span-2">
              <Panel>
                <PanelHeader
                  title={`Session ${openSession.sessionNumber}`}
                  action={
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        onClick={() => void exportConversationSession()}
                        disabled={exportingSession}
                      >
                        <Download size={15} />
                        {exportingSession ? 'Queuing' : 'Export PDF'}
                      </Button>
                      <Button type="button" variant="secondary" onClick={() => {
                        closeSession();
                        if (sessionSuperseded) void loadSessions();
                      }}>
                        Back to sessions
                      </Button>
                    </div>
                  }
                />
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 text-xs dark:border-slate-800">
                  <span ref={setFocusHost} />
                  <span className="feed-stream-name min-w-0 truncate intel-muted">Stream <bdi className="font-semibold text-slate-900 dark:text-slate-100">{openSession.streamTitle?.trim() || openSession.videoId}</bdi></span>
                  {sessionRefresh}
                  {sessionSuperseded && (
                    <span className="intel-muted" role="status">Return to sessions to open the latest conversation.</span>
                  )}
                  <span className="intel-muted" role="status">
                    {loadingSessionMessages ? 'Loading messages…' : formatNumber(sessionMessages.length) + ' of ' + formatNumber(sessionMessageTotal) + ' messages'}
                  </span>
                </div>
                <div className="grid grid-cols-2 divide-y divide-slate-200 border-b border-slate-200 text-sm dark:divide-slate-800 dark:border-slate-800">
                  <Metric label="Start" value={formatProfileDateTime(openSession.startAt)} title={formatDate(openSession.startAt)} />
                  <Metric label="Primary last seen" value={formatProfileDateTime(openSession.endAt)} title={formatDate(openSession.endAt)} />
                  <Metric label="Duration" value={formatSessionDuration(openSession.durationSeconds)} />
                  <Metric label="Primary messages" value={formatNumber(openSession.totalMessages)} />
                </div>
                <div className="p-4">
                  <div className="mb-2 text-xs font-semibold uppercase text-slate-500">Participants</div>
                  <div className="flex flex-wrap gap-2">
                    {primaryUser ? <ParticipantChip user={primaryUser} label="Primary" /> : null}
                    {sessionParticipants.map((user) => (
                      <ParticipantChip key={user.id} user={user} onRemove={() => removeSessionParticipant(user.id)} />
                    ))}
                  </div>
                  <form className="mt-4 flex gap-2" onSubmit={searchSessionUsers}>
                    <input
                      value={sessionQ}
                      onChange={(event) => setSessionQ(event.target.value)}
                      placeholder="Search another user"
                      className="h-10 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"
                    />
                    <Button type="submit" variant="secondary" disabled={searchingSessionUsers}>
                      <Plus size={15} />
                      Add User
                    </Button>
                  </form>
                  {sessionUserResults.length > 0 ? (
                    <div className="mt-3 divide-y divide-slate-200 rounded-md border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                      {sessionUserResults.map((user) => (
                        <div key={user.id} className="flex items-center gap-3 px-3 py-2">
                          {user.avatarUrl ? (
                            <img src={user.avatarUrl} alt="" className="h-8 w-8 rounded-full" />
                          ) : (
                            <span className="h-8 w-8 rounded-full bg-slate-200 dark:bg-slate-800" />
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium">{user.displayName}</div>
                            <div className="text-xs text-slate-500">{formatNumber(user._count.messages)} messages</div>
                          </div>
                          <Button type="button" className="h-8 px-2 text-xs" onClick={() => addSessionParticipant(user)}>
                            Add
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              </Panel>
              </div>
              <div className="space-y-4 xl:col-span-2">
              {hasMoreSessionMessages ? (
                <div className="flex justify-center">
                  <Button type="button" variant="secondary" onClick={loadMoreSessionMessages} disabled={loadingSessionMessages}>
                    Load more messages
                  </Button>
                </div>
              ) : null}
              </div>
            </>
          ) : (
            <div className="xl:col-span-2">
            <Panel>
              <PanelHeader
                title="Conversation Sessions"
                action={
                  primaryUser ? (
                    <Button type="button" variant="secondary" onClick={() => loadSessions(primaryUser, timeFilter, 1, false)} disabled={loadingSessions}>
                      Refresh
                    </Button>
                  ) : null
                }
              />
              {!primaryUser ? (
                <div className="p-4 text-sm text-slate-500">Select a primary user to view sessions.</div>
              ) : loadingSessions && sessions.length === 0 ? (
                <div className="p-4 text-sm text-slate-500">Loading conversation sessions...</div>
              ) : sessions.length === 0 ? (
                <div className="p-4 text-sm text-slate-500">No sessions found for the selected user and time range.</div>
              ) : (
                <div className="p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm text-slate-500">
                      Sessions for <span className="font-semibold text-slate-800 dark:text-slate-200">{primaryUser.displayName}</span>
                    </div>
                    <div className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600 dark:bg-slate-900 dark:text-slate-300">
                      Newest first
                    </div>
                  </div>

                  <div className="w-full min-w-0 overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800">
                    <div className="hidden min-w-0 session-columns gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:bg-slate-950/60 lg:grid">
                      <div className="truncate">Session</div>
                      <div className="truncate">Start</div>
                      <div className="truncate">End</div>
                      <div className="truncate">Duration</div>
                      <div className="truncate">Messages</div>
                      <div className="truncate text-center">Action</div>
                    </div>
                    <div className="divide-y divide-slate-200 dark:divide-slate-800">
                      {sessions.map((session) => (
                        <div
                          key={session.sessionNumber}
                          className="grid min-w-0 gap-2 bg-white px-3 py-3 transition hover:bg-slate-50 dark:bg-slate-950/20 dark:hover:bg-slate-900/40 session-columns lg:items-center"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-medium uppercase tracking-wide text-slate-500 lg:hidden">Session</div>
                            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                              <button type="button" className="text-left text-sm font-semibold text-blue-700 hover:underline dark:text-blue-300" onClick={() => void openConversationSession(session)}>
                                Session {session.sessionNumber}
                              </button>
                              <span className="truncate text-xs text-slate-500" title={session.streamTitle || session.videoId}>
                                {session.streamTitle || session.videoId}
                              </span>
                            </div>
                            <div className="text-xs text-slate-500">Last seen {formatTimeAgo(session.endAt)}</div>
                          </div>
                          <CompactSessionField label="Start" value={formatDate(session.startAt)} />
                          <CompactSessionField label="End" value={formatDate(session.endAt)} />
                          <CompactSessionField label="Duration" value={formatSessionDuration(session.durationSeconds)} />
                          <CompactSessionField label="Messages" value={formatNumber(session.totalMessages)} />
                          <div className="flex justify-start lg:justify-center">
                            <Button type="button" variant="secondary" className="h-8 whitespace-nowrap px-3 text-xs" onClick={() => openFullChat(session)}>
                              Full Chat
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                  {hasMoreSessions ? (
                    <div className="flex justify-center pt-2">
                      <Button type="button" variant="secondary" onClick={loadMoreSessions} disabled={loadingSessions}>
                        Load more sessions
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}
            </Panel>
            </div>
          )}
          </div>}
        </>
      )}
    </div>
    {view === 'messages' && primaryUser && (
        <ChatFeed
          title={selectedUsers.length > 1 ? 'Combined Messages' : 'Messages'}
          messages={intel?.messages ?? []}
          streamName={messageStream?.title || messageStream?.videoId || ''}
          focusHost={focusHost}
          className="docked-timeline profile-timeline"
          showHeader={false}
          groupSummary={groupSummary}
          bodyClassName="max-h-[680px]"
          emptyText={loadingIntelligenceMessages ? 'Loading messages…' : 'No messages found for the selected users and time range'}
          groupByDate={orderWindowHours === 0}
          groupByOrderWindow={orderWindowHours > 0 ? { hours: orderWindowHours, anchor: displayOrderAnchor } : undefined}
        />
    )}
    {view === 'sessions' && openSession && primaryUser && (
        <ChatFeed
          title="Session Timeline"
          streamName={openSession.streamTitle?.trim() || openSession.videoId}
          messages={sessionMessages}
          focusHost={focusHost}
          focusWidget={sessionRefresh}
          className="docked-timeline session-timeline"
          participantColors={new Map([primaryUser, ...sessionParticipants].map((u, i) =>
            [u.id, ['#a9d4ff','#a8e4cc','#d4bdff','#f2baca','#9adbe3','#edbda7','#bddeac','#c4cafa','#e1b8df','#bde3f4'][i % 10]!]))}
          bodyRef={timelineRef}
          showHeader={false}
          bodyClassName="max-h-[680px]"
          emptyText="No messages found inside this session window"
        />
    )}
    </>
  );
}

function Metric({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <div className="min-w-0 px-3 py-2.5 md:px-2.5">
      <div className="truncate text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 truncate whitespace-nowrap text-sm font-semibold text-slate-900 dark:text-slate-100" title={title ?? value}>{value}</div>
    </div>
  );
}

interface ActivityData {
  sessions: number; average: number; days: number; hours: number[]; peak: number; stream: string; last: string;
}

function Activity({ user, time, streamId }: { user: ChatAuthor; time: TimeFilterValue; streamId: string }) {
  const [data, setData] = useState<ActivityData | null>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick(value => value + 1), 60000);
    return () => window.clearInterval(timer);
  }, []);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const params = new URLSearchParams();
    const from = getTimeFilterStart(time);
    if (from) params.set('from', from);
    if (streamId) params.set('streamId', streamId);
    let active = true;
    setFailed(false);
    void apiFetch<ActivityData | null>('/users/' + user.id + '/activity?' + params)
      .then(result => { if (active) setData(result); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [user.id, streamId, time, attempt]);
  if (failed) return <button onClick={() => retry(n => n + 1)}>Activity unavailable · Retry</button>;
  if (!data) return <p className="intel-muted text-sm">{data === null ? 'No activity in this range' : 'Loading activity…'}</p>;
  const hour = (n: number) => (n % 12 || 12) + (n < 12 ? ' AM' : ' PM');
  const current = hover ?? data.peak;
  const max = Math.max(...data.hours, 1);
  return <section className="activity-panel" aria-label="Profile activity">
    <header><h2>Activity</h2><bdi>{user.displayName}</bdi>
      <time title={formatDate(data.last)}>Last active {formatTimeAgo(data.last)}</time>
    </header>
    <dl>{[
      ['Sessions', formatNumber(data.sessions)],
      ['Average duration', data.average ? formatSessionDuration(data.average) : '0 min'],
      ['Active days', formatNumber(data.days)],
      ['Most active hour', hour(data.peak) + ' PKT'],
      ['Most active stream', data.stream]
    ].map(([label,value]) => <div key={label}><dt>{label}</dt><dd title={value}>{value}</dd></div>)}</dl>
    <div className="hour-caption">Messages by hour · PKT <span>{hour(current)} · {formatNumber(data.hours[current]!)}</span></div>
    <div className="hour-chart" onMouseLeave={() => setHover(null)}>
      {data.hours.map((n,i) => <button key={i} type="button" aria-label={hour(i) + ', ' + n + ' messages'}
        data-peak={i === current} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
        onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}>
        <i style={{ height: Math.max(n ? 4 : 1, 68 * n / max) }} />
        <span>{i % 3 === 0 ? hour(i) : ''}</span>
      </button>)}
    </div>
  </section>;
}

function ProfileAvatar({ user }: { user: ChatAuthor }) {
  const [failed, setFailed] = useState(false);
  return user.avatarUrl && !failed
    ? <img className="intel-avatar" src={user.avatarUrl} alt="" onError={() => setFailed(true)} />
    : <span className="intel-avatar" aria-hidden>{Array.from(user.displayName.replace(/^@/, ''))[0]?.toUpperCase() || '?'}</span>;
}

function ProfileStat({ icon: Icon, label, value, title }: { icon: LucideIcon; label: string; value: string; title?: string | undefined }) {
  return (
    <div className="min-w-0">
      <div className="intel-muted flex items-center gap-1.5 text-xs"><Icon size={14} />{label}</div>
      <div className="mt-1 truncate font-semibold tabular-nums" title={title ?? value}>{value}</div>
    </div>
  );
}

function formatProfileDateTime(value: string | null) {
  if (!value) return 'n/a';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: PAKISTAN_TIME_ZONE
  }).format(new Date(value));
}

function CompactSessionField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500 lg:hidden">{label}</div>
      <div className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100" title={value}>
        {value}
      </div>
    </div>
  );
}

function ParticipantChip({ user, label, onRemove }: { user: ChatAuthor; label?: string; onRemove?: () => void }) {
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-800 dark:bg-slate-950">
      {user.avatarUrl ? <img src={user.avatarUrl} alt="" className="h-5 w-5 rounded-full" /> : <span className="h-5 w-5 rounded-full bg-slate-200 dark:bg-slate-800" />}
      <span className="max-w-[220px] truncate">{user.displayName}</span>
      {label ? <span className="text-slate-400">{label}</span> : null}
      {onRemove ? (
        <button type="button" onClick={onRemove} className="rounded text-slate-500 hover:text-red-600" aria-label={`Remove ${user.displayName}`}>
          <X size={13} />
        </button>
      ) : null}
    </span>
  );
}

function getTimeFilterStart(value: TimeFilterValue) {
  const option = TIME_FILTERS.find((filter) => filter.value === value);
  if (!option || !('hours' in option)) return undefined;
  return new Date(Math.floor(Date.now() / 1000) * 1000 - option.hours * 60 * 60 * 1000).toISOString();
}

function getNextOrderWindowAnchor(value: TimeFilterValue) {
  const selected = TIME_FILTERS.find((filter) => filter.value === value);
  const hours = selected && 'hours' in selected ? selected.hours : 0;
  const pakistanOffsetMs = 5 * 60 * 60 * 1000;
  const pakistanNow = new Date(Date.now() + pakistanOffsetMs);
  if (hours >= 24) {
    pakistanNow.setUTCHours(24, 0, 0, 0);
  } else if (hours > 0) {
    pakistanNow.setUTCHours(pakistanNow.getUTCHours() + 1, 0, 0, 0);
  }
  return new Date(pakistanNow.getTime() - pakistanOffsetMs).toISOString();
}

function getTimeFilterLabel(value: TimeFilterValue) {
  return TIME_FILTERS.find((filter) => filter.value === value)?.label ?? 'All time';
}

function formatSessionDuration(seconds: number) {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return '< 1 minute';
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (remainingMinutes === 0) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return `${hours}h ${remainingMinutes}m`;
}

function formatTimeAgo(value: string | Date | null | undefined) {
  if (!value) return 'not seen yet';
  const minutes = Math.floor(Math.max(0, Date.now() - new Date(value).getTime()) / 60_000);
  if (!Number.isFinite(minutes)) return 'not seen yet';
  if (minutes < 1) return 'just now';
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const remainingMinutes = minutes % 60;
  if (days >= 2) return `${days} days ago`;
  if (days === 1) return `1 day${hours ? ` ${hours} ${hours === 1 ? 'hour' : 'hours'}` : ''} ago`;
  if (hours) return `${hours} ${hours === 1 ? 'hour' : 'hours'}${remainingMinutes ? ` ${remainingMinutes} ${remainingMinutes === 1 ? 'minute' : 'minutes'}` : ''} ago`;
  return `${remainingMinutes} ${remainingMinutes === 1 ? 'minute' : 'minutes'} ago`;
}

function uniqueAuthors(authors: ChatAuthor[]) {
  const seen = new Set<string>();
  return authors.filter((author) => {
    if (seen.has(author.id)) return false;
    seen.add(author.id);
    return true;
  });
}
