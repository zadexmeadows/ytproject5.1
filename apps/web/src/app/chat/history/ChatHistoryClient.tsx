'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Clock3, Download, Loader2 } from 'lucide-react';
import { DashboardShell } from '@/components/DashboardShell';
import { PageHeader } from '@/components/PageHeader';
import { Panel, PanelHeader } from '@/components/Panel';
import { Button } from '@/components/Button';
import { ChatFeed } from '@/components/ChatFeed';
import { apiFetch } from '@/lib/api';
import { formatDate, formatNumber } from '@/lib/format';
import { useToast } from '@/components/Toast';

const PAGE_SIZE = 250;

export interface ChatHistoryInitialParams {
  streamId?: string;
  from?: string;
  to?: string;
}

interface MessageRow {
  id: string;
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

interface PaginationState {
  page: number;
  pageSize: number;
  total: number;
  pageCount: number;
}

export function ChatHistoryClient({ initialParams }: { initialParams: ChatHistoryInitialParams }) {
  return (
    <DashboardShell>
      <ChatHistoryContent initialParams={initialParams} />
    </DashboardShell>
  );
}

function ChatHistoryContent({ initialParams }: { initialParams: ChatHistoryInitialParams }) {
  const { pushToast } = useToast();
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [streams, setStreams] = useState<StreamRow[]>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    page: 1,
    pageSize: PAGE_SIZE,
    total: 0,
    pageCount: 0
  });
  const [focusHost, setFocusHost] = useState<HTMLSpanElement | null>(null);
  const [firstPage, setFirstPage] = useState(1);
  const [lastPage, setLastPage] = useState(1);
  const [jump, setJump] = useState('1');
  const [continuous, setContinuous] = useState(true);
  const body = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const token = useRef(0);
  const previousTop = useRef(0);
  const anchor = useRef<{ id: string; y: number } | null>(null);
  const firstNumber = messages.length ? (firstPage - 1) * PAGE_SIZE + 1 : 0;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);

  const hasRequiredRange = Boolean(initialParams.from && initialParams.to);

  useEffect(() => {
    void apiFetch<{ streams: StreamRow[] }>('/streams').then((data) => setStreams(data.streams));
  }, []);

  const load = useCallback(async (page: number, mode: 'jump' | 'before' | 'after' = 'jump') => {
    if (mode !== 'jump' && pending.current) return;
    const request = ++token.current;
    if (!hasRequiredRange || !initialParams.from || !initialParams.to) {
      setLoading(false);
      setError('Choose a start and end time from the Live Chat page.');
      return;
    }

    pending.current = true;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        from: initialParams.from,
        to: initialParams.to,
        page: String(page),
        pageSize: String(PAGE_SIZE)
      });
      if (initialParams.streamId) params.set('streamId', initialParams.streamId);

      const data = await apiFetch<{ messages: MessageRow[]; pagination: PaginationState }>(`/messages/history?${params}`);
      if (request !== token.current) return;
      if (mode !== 'jump' && body.current) {
        const top = body.current.getBoundingClientRect().top;
        const row = Array.from(body.current.querySelectorAll<HTMLElement>('[data-message-id]'))
          .find(el => el.getBoundingClientRect().bottom > top);
        if (row) anchor.current = { id: row.dataset.messageId!, y: row.getBoundingClientRect().top };
      } else anchor.current = null;
      // Keep at most five contiguous pages mounted, even for multi-day extracts.
      setMessages(old => {
        if (mode === 'jump') return data.messages;
        const before = mode === 'before';
        const joined = before ? [...data.messages, ...old] : [...old, ...data.messages];
        const rows = Array.from(new Map(joined.map(m => [m.id, m])).values());
        return before ? rows.slice(0, PAGE_SIZE * 5) : rows.slice(-PAGE_SIZE * 4 - data.messages.length);
      });
      setFirstPage(previous => mode === 'after' ? Math.max(previous, page - 4) : page);
      setLastPage(previous => mode === 'before' ? Math.min(previous, page + 4) : page);
      setJump(String(page));
      setPagination(data.pagination);
    } catch (err) {
      if (request === token.current) setError(err instanceof Error ? err.message : 'Could not load this chat extract.');
    } finally {
      if (request === token.current) { pending.current = false; setLoading(false); }
    }
  }, [hasRequiredRange, initialParams.from, initialParams.streamId, initialParams.to]);

  useEffect(() => { void load(1); return () => { token.current++; }; }, [load]);

  useLayoutEffect(() => {
    const box = body.current;
    if (!box) return;
    const saved = anchor.current;
    const row = saved && box.querySelector('[data-message-id="' + saved.id + '"]');
    if (row && saved) box.scrollTop += row.getBoundingClientRect().top - saved.y;
    else box.scrollTop = 0;
    previousTop.current = box.scrollTop;
    anchor.current = null;
  }, [messages]);

  function onScroll(event: React.UIEvent<HTMLDivElement>) {
    const box = event.currentTarget;
    const delta = box.scrollTop - previousTop.current;
    previousTop.current = box.scrollTop;
    if (loading || !continuous || pending.current) return;
    if (delta < 0 && box.scrollTop < 160 && firstPage > 1) void load(firstPage - 1, 'before');
    if (delta > 0 && box.scrollHeight - box.scrollTop - box.clientHeight < 160 && lastPage < pagination.pageCount)
      void load(lastPage + 1, 'after');
  }

  // A single page of a longer extract cannot establish that every page has the same source.
  const first = messages[0];
  const singleStreamId = initialParams.streamId || (
    first && messages.length === pagination.total && messages.every(row => row.streamId === first.streamId)
      ? first.streamId : undefined
  );
  const stream = streams.find(item => item.id === singleStreamId);
  const streamLabel = singleStreamId
    ? stream?.title || stream?.videoId || first?.streamTitle || first?.videoId || 'Selected stream'
    : 'All streams';

  // Format in the browser's locale after hydration.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const rangeLabel = useMemo(() => {
    if (!mounted) return '…';
    if (!initialParams.from || !initialParams.to) return 'No range selected';
    return `${formatDate(initialParams.from)} to ${formatDate(initialParams.to)}`;
  }, [mounted, initialParams.from, initialParams.to]);

  async function exportExtract() {
    if (!initialParams.from || !initialParams.to) return;

    setExporting(true);
    try {
      await apiFetch('/exports', {
        method: 'POST',
        body: JSON.stringify({
          format: 'PDF',
          type: 'DATE_RANGE',
          filters: {
            ...(initialParams.streamId ? { streamId: initialParams.streamId } : {}),
            from: initialParams.from,
            to: initialParams.to
          }
        })
      });
      pushToast('Past chat PDF queued', 'success');
    } catch (err) {
      pushToast(err instanceof Error ? err.message : 'Could not queue past chat PDF', 'error');
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <div className="history-controls">
        <PageHeader
          title="Past Chat Extract"
          action={
            <Link
              href="/chat"
              className="inline-flex h-9 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 transition hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800"
            >
              <ChevronLeft size={16} />
              Live Chat
            </Link>
          }
        />

        <Panel className="mb-4">
          <PanelHeader
            title="Extract Window"
            action={
              loading ? (
                <span className="inline-flex items-center gap-2 text-xs font-medium text-slate-500">
                  <Loader2 size={14} className="animate-spin" />
                  Loading
                </span>
              ) : (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void exportExtract()}
                  disabled={!hasRequiredRange || pagination.total === 0 || exporting}
                >
                  <Download size={15} />
                  {exporting ? 'Queuing' : 'Export PDF'}
                </Button>
              )
            }
          />
          <div className="history-details grid gap-2 p-3 md:grid-cols-3">
            <InfoCard label="Stream" value={streamLabel} />
            <InfoCard label="Time range" value={rangeLabel} />
            <InfoCard label="Messages found" value={formatNumber(pagination.total)} />
          </div>
        </Panel>

        {error ? (
          <Panel className="mb-4 border-red-500/30 bg-red-500/10">
            <div className="flex items-start gap-3 p-4 text-sm text-red-700 dark:text-red-200">
              <Clock3 size={18} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          </Panel>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center gap-2">
            <span ref={setFocusHost} />
            <div>
              <h2 className="font-semibold">Timeline Chat</h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">{formatNumber(firstNumber)}–{formatNumber(firstNumber + Math.max(0, messages.length - 1))} of {formatNumber(pagination.total)}</span>
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={continuous} onChange={e => setContinuous(e.target.checked)} />Continuous scroll
          </label>
          <form className="flex w-full flex-wrap items-center gap-2 text-xs" onSubmit={e => {
            e.preventDefault(); if (!loading) void load(Number(jump));
          }}>
            <label>Page <input className="w-16 rounded-md border bg-transparent p-2 dark:border-slate-700" type="number"
              disabled={loading} min={1} max={Math.max(1,pagination.pageCount)} value={jump} required onChange={e => setJump(e.target.value)} /></label>
            <span>of {Math.max(1,pagination.pageCount)}</span>
            <Button disabled={loading || !pagination.total}>Go</Button>
          </form>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={loading || firstPage <= 1} onClick={() => void load(1)}>First</Button>
            <Button variant="secondary" disabled={loading || firstPage <= 1} onClick={() => void load(firstPage - 1)}>
              <ChevronLeft size={14}/>Previous
            </Button>
            <Button variant="secondary" disabled={loading || lastPage >= pagination.pageCount} onClick={() => void load(lastPage + 1)}>
              Next<ChevronRight size={14}/>
            </Button>
            <Button variant="secondary" disabled={loading || lastPage >= pagination.pageCount} onClick={() => void load(pagination.pageCount)}>Last</Button>
          </div>
        </div>
      </div>
      <ChatFeed
        title="Timeline Chat"
        streamName={singleStreamId ? streamLabel : ''}
        bodyRef={body}
        onBodyScroll={onScroll}
        onBodyWheel={event => {
          if (continuous && !loading && event.deltaY < 0 && event.currentTarget.scrollTop <= 0 && firstPage > 1) {
            void load(firstPage - 1, 'before');
          }
        }}
        compact
        showHeader={false}
        focusHost={focusHost}
        messages={messages}
        className="docked-timeline history-timeline"
        bodyClassName="max-h-[75dvh]"
        emptyText={loading ? 'Loading chat messages...' : 'No messages found in this time range'}
      />

    </>
  );
}

function InfoCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-950">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 break-words text-sm font-semibold text-slate-950 dark:text-slate-100">{value}</div>
    </div>
  );
}
