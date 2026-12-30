'use client';

import {
  Copy, ArrowRight, ExternalLink, MessagesSquare, MessageCircle, UserRound, UsersRound, Search,
  ArrowLeft,
  ArrowUpToLine,
  ArrowDownToLine,
  ArrowUp,
  ArrowDown,
  Maximize, Minimize,
  MessageSquare,
  Radio,
  Pin,
  Star,
  Users,
  X,
  Crosshair,
} from 'lucide-react';
import { type MouseEvent, useId, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { apiFetch } from '@/lib/api';
import { clsx } from 'clsx';
import { PAKISTAN_TIME_ZONE } from '@ytbot/shared';
import {
  formatCalendarDate,
  formatDate,
  formatNumber,
  formatTime,
  pakistanDateKey,
} from '@/lib/format';

export interface ChatFeedMessage {
  authorId?: string | null;
  streamId?: string;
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
  videoId?: string;
  streamTitle?: string | null;
  stream?: { title?: string | null; videoId?: string | null } | null;
  author?: {
    id?: string;
    displayName?: string | null;
    avatarUrl?: string | null;
    authorChannelId?: string | null;
  } | null;
}

interface ChatMessagePart {
  type: 'text' | 'emoji';
  text: string;
  alt?: string | null;
  src?: string | null;
  emojiId?: string | null;
}

function FocusButton({ active = false, onClick }: { active?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={clsx('preview-focus-button', active && 'preview-focus-exit')}
      aria-label={active ? 'Exit focus mode' : 'Focus mode'}
      title={active ? 'Exit focus mode (Esc)' : 'Focus mode'} onClick={onClick}>
      {active ? <Minimize size={16} /> : <Maximize size={16} />}
    </button>
  );
}

interface ChatFeedProps {
  focusHost?: HTMLElement | null;
  focusWidget?: React.ReactNode;
  participantColors?: Map<string, string>;
  streamName?: string;
  title: string;
  messages: ChatFeedMessage[];
  className?: string;
  bodyClassName?: string;
  compact?: boolean;
  density?: 'normal' | 'tight';
  live?: boolean;
  showHeader?: boolean;
  bodyOverlay?: React.ReactNode;
  rightLabel?: string | undefined;
  emptyText?: string;
  bottomRef?: React.Ref<HTMLDivElement>;
  bodyRef?: React.Ref<HTMLDivElement>;
  onBodyWheel?: React.WheelEventHandler<HTMLDivElement> | undefined;
  onBodyScroll?: React.UIEventHandler<HTMLDivElement> | undefined;
  onInspect?: (message: ChatFeedMessage) => void;
  onViewContext?: (message: ChatFeedMessage) => void;
  groupSummary?: HTMLElement | null;
  groupByDate?: boolean;
  groupByOrderWindow?: { hours: number; anchor: string } | undefined;
}

export function ChatFeed({
  participantColors,
  focusHost,
  focusWidget,
  streamName,
  title,
  messages,
  className,
  bodyClassName,
  compact = false,
  density = 'tight',
  live = false,
  showHeader = true,
  bodyOverlay,
  rightLabel,
  emptyText = 'No messages found',
  bottomRef,
  bodyRef,
  onBodyScroll,
  onBodyWheel,
  onInspect,
  onViewContext,
  groupSummary = null,
  groupByDate = false,
  groupByOrderWindow,
}: ChatFeedProps) {
  const [focused, setFocused] = useState(false);
  const feed = useRef<HTMLElement>(null);
  const focusDialog = useRef<HTMLDialogElement>(null);
  const savedTop = useRef<number | null>(null);
  function toggleFocus() {
    savedTop.current = feed.current?.querySelector('.app-chat-feed-body')?.scrollTop ?? 0;
    setFocused(value => !value);
  }
  useLayoutEffect(() => {
    const dialog = focusDialog.current;
    if (focused) dialog?.showModal();
    const list = feed.current?.querySelector('.app-chat-feed-body');
    if (list && savedTop.current !== null) list.scrollTop = savedTop.current;
    return () => dialog?.close();
  }, [focused]);
  const [contextId, setContextId] = useState<string | null>(null);
  const [inspected, setInspected] = useState<ChatFeedMessage | null>(null);
  const { onMessageClick, menu } = useMessageActions(
    message => {
      if (focused && onInspect) toggleFocus();
      (onInspect ?? setInspected)(message);
    },
    onViewContext ?? (message => setContextId(message.id)),
  );
  const pinnedMessages = live ? messages.filter(
    (message) => normalizeType(message.messageType) === 'PINNED',
  ) : [];
  const normalMessages = live ? messages.filter(
    (message) => normalizeType(message.messageType) !== 'PINNED',
  ) : messages;
  const featuredPinned = pinnedMessages[0];
  const visibleMessages = featuredPinned
    ? [...pinnedMessages.slice(1), ...normalMessages]
    : normalMessages;
  const tight = density === 'tight';

  const inspector = inspected && (
    <MessageInspector message={inspected} messages={messages} onSelect={setInspected} onClose={() => setInspected(null)} />
  );
  const context = contextId && <MessageContext initialId={contextId} close={() => setContextId(null)} />;
  const content = (
    <>
      {bodyOverlay ? (
        <div className="pointer-events-none absolute inset-0 z-10">{bodyOverlay}</div>
      ) : null}

      <div
        ref={bodyRef}
        onScroll={onBodyScroll}
        onWheel={onBodyWheel}
        className={clsx(
          'app-chat-feed-body overflow-y-auto [overflow-anchor:none]',
          tight ? 'space-y-1.5 px-2.5 py-2 sm:px-3' : 'space-y-2 px-3 py-3 sm:px-4',
          !showHeader && (tight ? 'pt-3' : 'pt-4'),
          bodyClassName,
        )}
      >
        {messages.length > 0 && (groupByOrderWindow || groupByDate) ? (
          <GroupedMessages
            groups={groupByOrderWindow
              ? groupMessagesByOrderWindow(messages, groupByOrderWindow.hours, groupByOrderWindow.anchor)
              : groupMessagesByDate(messages)}
            groupSummary={groupSummary}
            hideStream={Boolean(streamName)}
            compact={compact}
            tight={tight}
            onMessageClick={onMessageClick}
          />
        ) : null}
        {messages.length > 0 && !groupByDate && !groupByOrderWindow ? (
          <>
            {featuredPinned ? (
              <PinnedMessage
                message={featuredPinned}
                hideStream={Boolean(streamName)}
                compact={compact}
                tight={tight}
                onClick={event => onMessageClick(featuredPinned, event)}
              />
            ) : null}
            {visibleMessages.map((message) => (
              <ChatMessageItem
                key={`${message.id}-${message.capturedAt}`}
                message={message}
                participantColor={participantColors?.get(message.authorId || message.author?.id || '')}
                hideStream={Boolean(streamName)}
                compact={compact}
                tight={tight}
                onClick={event => onMessageClick(message, event)}
              />
            ))}
          </>
        ) : null}
        {messages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/10 bg-white/[0.03] px-4 py-8 text-center text-sm text-slate-400">
            {emptyText}
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>
    </>
  );
  const focusButton = <FocusButton onClick={toggleFocus} />;
  return (
    <section ref={feed}
      className={clsx(
        streamName && 'single-stream',
        'app-chat-feed relative overflow-hidden rounded-2xl bg-[#090909] text-slate-100 shadow-[0_18px_50px_rgba(0,0,0,0.26)]',
        className,
      )}
    >
      {showHeader ? (
        <div className="feed-heading flex items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-3">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-500/12 text-violet-300">
              <MessageSquare size={18} />
            </span>
            <div className="min-w-0">
              <h2 className="truncate text-lg font-semibold tracking-normal text-white sm:text-xl">
                {title}
              </h2>
              {streamName && (
                <div className="feed-stream-name mt-0.5 flex items-center gap-1.5 text-xs">
                  <Radio size={14} className="shrink-0 text-blue-500" aria-hidden />
                  <span>Stream</span>
                  <bdi className="truncate font-semibold" title={streamName}>{streamName}</bdi>
                </div>
              )}
            </div>
            {live ? (
              <span className="inline-flex items-center gap-2 rounded-md bg-red-500/80 px-2.5 py-1 text-[11px] font-semibold uppercase text-white shadow-lg shadow-red-950/30">
                <span className="h-1.5 w-1.5 rounded-full bg-red-200" />
                Live
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-3 text-sm text-slate-300">
            {rightLabel ? (
              <span className="hidden items-center gap-2 sm:inline-flex">
                <Users size={17} />
                {rightLabel}
              </span>
            ) : null}
            {focusButton}
          </div>
        </div>
      ) : null}

      {focusHost && createPortal(focusButton, focusHost)}
      {focused ? (
        <dialog ref={focusDialog} className="preview-focus-dialog" aria-label={title + ' focus mode'}
          onCancel={event => {
            event.preventDefault();
            event.stopPropagation();
            if (inspected) setInspected(null);
            else toggleFocus();
          }}>
          <div className={clsx('app-chat-feed message-detail preview-focus-feed', streamName && 'single-stream')}>
            {content}
          </div>
          {focusWidget && <div className="preview-focus-widget">{focusWidget}</div>}
          <FocusButton active onClick={toggleFocus} />
          {menu}
          {inspector}
          {context}
        </dialog>
      ) : (
        <>
          {content}
          {menu}
          {inspector && createPortal(inspector, document.body)}
          {context}
        </>
      )}
    </section>
  );
}

type ContextPage = {
  messages: ChatFeedMessage[];
  stream: { title: string | null; videoId: string };
  hasBefore: boolean;
  hasAfter: boolean;
};
type Conversation = ContextPage & { center: string; size: number };

const DEFAULT_CONTEXT_SIZE = 30;

export function MessageContext({ initialId, close }: { initialId: string; close: () => void }) {
  const [focused, setFocused] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<Conversation | null>(null);
  const [count, setCount] = useState(String(DEFAULT_CONTEXT_SIZE));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [matchId, setMatchId] = useState('');
  const [markAuthor, setMarkAuthor] = useState(true);
  const [back, setBack] = useState<Conversation[]>([]);
  const request = useRef<AbortController | null>(null);
  const position = useRef<'center' | 'before' | 'after'>('center');
  const oldHeight = useRef(0);

  function centerRow() {
    const box = list.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (box && row) {
      box.scrollTop +=
        row.getBoundingClientRect().top -
        box.getBoundingClientRect().top -
        (box.clientHeight - row.offsetHeight) / 2;
    }
  }

  async function load(
    id: string,
    size: number,
    direction: 'around' | 'before' | 'after' = 'around',
    previous?: Conversation,
  ) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const page = await apiFetch<ContextPage>(
        '/messages/' + encodeURIComponent(id) + '/context?size=' + size + '&direction=' + direction,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (direction === 'around' || !previous) {
        if (previous && previous.center !== id) setBack((stack) => [...stack.slice(-29), previous]);
        position.current = 'center';
        setView({ ...page, center: id, size });
        setCount(String(size));
      } else {
        const earlier = direction === 'before';
        oldHeight.current = list.current?.scrollHeight ?? 0;
        position.current = direction;
        setView(
          earlier
            ? {
                ...previous,
                messages: [...page.messages, ...previous.messages],
                hasBefore: page.hasBefore,
              }
            : {
                ...previous,
                messages: [...previous.messages, ...page.messages],
                hasAfter: page.hasAfter,
              },
        );
      }
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(reason instanceof Error ? reason.message : 'Could not load context.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    const el = dialog.current!;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    el.showModal();
    void load(initialId, DEFAULT_CONTEXT_SIZE);
    return () => {
      request.current?.abort();
      el.close();
      document.body.style.overflow = overflow;
    };
  }, [initialId]);

  useLayoutEffect(() => {
    const box = list.current;
    if (!view || !box) return;
    if (position.current === 'center') centerRow();
    if (position.current === 'before') box.scrollTop += box.scrollHeight - oldHeight.current;
  }, [view]);

  const [inspected, setInspected] = useState<ChatFeedMessage | null>(null);
  function showAround(message: ChatFeedMessage) {
    if (!view || busy) return;
    setInspected(null);
    if (message.id === view.center) centerRow();
    else void load(message.id, view.size, 'around', view);
  }
  const { onMessageClick, menu } = useMessageActions(
    message => setInspected({ ...message, stream: view?.stream ?? null }), showAround,
  );
  const index = view?.messages.findIndex((m) => m.id === view.center) ?? 0;
  const selected = view?.messages[index];
  const identity = (m: ChatFeedMessage) => m.authorId || m.author?.id || m.authorChannelId;
  const needle = query.trim().toLowerCase();
  const hits = needle ? view?.messages.filter(m =>
    [m.authorName, m.messageText].some(text => text?.toLowerCase().includes(needle))) ?? [] : [];
  const hitIndex = hits.findIndex(m => m.id === matchId);
  function jumpMatch(direction: number) {
    const i = hitIndex < 0 ? (direction > 0 ? 0 : hits.length - 1) : (hitIndex + direction + hits.length) % hits.length;
    const hit = hits[i];
    if (!hit) return;
    setMatchId(hit.id);
    list.current?.querySelector('[data-message-id="' + hit.id + '"]')?.scrollIntoView({ block: 'center' });
  }
  const last = view?.messages.at(-1);
  const button =
    'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-700 px-2 xl:px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50';

  return (
    <dialog
      ref={dialog}
      aria-labelledby="context-title"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (inspected) setInspected(null);
        else if (focused) setFocused(false);
        else close();
      }}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none overflow-hidden border-0 bg-[#101010] p-0 text-slate-100"
    >
      <div data-focused={focused} className="context-layout flex h-full min-w-0 flex-col">
        <header className="context-summary flex flex-wrap items-center gap-2 p-3 text-xs">
          <div className="context-name min-w-0 flex-1 basis-36">
            <h2 id="context-title" className="truncate text-sm font-semibold">
              Message Context
            </h2>

          </div>
          <h3 className="context-label">Stream information</h3>
          {view && (
            <div className="context-stream">
              <Radio size={16} aria-hidden />
              <span>Stream</span>
              <bdi>{view.stream.title?.trim() || view.stream.videoId}</bdi>
            </div>
          )}
          {selected && <time className="w-full text-slate-400">{formatDate(selected.capturedAt)}</time>}
          <h3 className="context-label">Message range</h3>
          <form
            className="flex shrink-0 items-center gap-2 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              if (view) void load(view.center, Number(count));
            }}
          >
            <label>
              Each side{' '}
              <input
                type="number"
                min={1}
                max={100}
                required
                value={count}
                onChange={(e) => setCount(e.target.value)}
                className="ml-1 w-16 rounded-md border border-slate-700 bg-slate-950 px-2 py-1.5 text-white"
              />
            </label>
            <button className={button} disabled={busy || !view}>
              Apply
            </button>
          </form>
          {view && selected && (
              <div className="context-counts leading-5 text-slate-400">
                <div>{index} before · {view.messages.length - index - 1} after</div>
                <div>{busy ? 'Loading…' : 'Selected message ' + (index + 1) + ' of ' + view.messages.length}</div>
              </div>
          )}
          <h3 className="context-label">Search loaded messages</h3>
          <div className="context-search">
            <input type="search" value={query} onChange={e => { setQuery(e.target.value); setMatchId(''); }}
              onKeyDown={e => { if (e.key === 'Enter') jumpMatch(e.shiftKey ? -1 : 1); }}
              placeholder="Message or username" aria-label="Search loaded context" />
            {needle && <span>{hitIndex + 1}/{hits.length}</span>}
            <button className={button} aria-label="Previous match" disabled={!hits.length} onClick={() => jumpMatch(-1)}><ArrowUp size={14}/></button>
            <button className={button} aria-label="Next match" disabled={!hits.length} onClick={() => jumpMatch(1)}><ArrowDown size={14}/></button>
          </div>
          <label className="mt-1 flex items-center gap-2"><input type="checkbox" checked={markAuthor}
            onChange={e => setMarkAuthor(e.target.checked)} />Highlight selected author</label>
        {error && (
          <div role="alert" className="px-4 py-2 text-sm text-red-300">
            {error}{' '}
            <button
              className="underline"
              onClick={() => void load(view?.center ?? initialId, view?.size ?? DEFAULT_CONTEXT_SIZE)}
            >
              Retry
            </button>
          </div>
        )}
        </header>
        <nav aria-label="Message navigation" className="context-navigation flex flex-wrap items-center gap-2 px-3 pb-2">
          <div className="context-window-actions" role="group" aria-label="Window controls">
          {back.length > 0 && (
            <button
              className={button + " context-back"}
              disabled={busy}
              onClick={() => {
                const prev = back[back.length - 1]!;
                setBack(back.slice(0, -1));
                setCount(String(prev.size));
                setError('');
                position.current = 'center';
                setView(prev);
              }}
            >
              <ArrowLeft size={15} /> Back
            </button>
          )}

            <FocusButton active={focused} onClick={() => setFocused(value => !value)} />
            <button aria-label="Close context" className={button} onClick={close}>
              <X size={18} />
            </button>
          </div>
          <h3 className="context-label">Navigation</h3>
          {view && selected && last && (
            <>
              <button
                className={button}
                disabled={busy || !view.hasBefore}
                onClick={() => void load(view.messages[0]!.id, view.size, 'before', view)}
              >
                <ArrowUp size={14} />
                {view.hasBefore ? 'Earlier ' + view.size : 'At start'}
              </button>
              <button
                className={button}
                disabled={busy}
                onClick={() => void load(last.id, view.size, 'after', view)}
              >
                <ArrowDown size={14} />
                {view.hasAfter ? 'Later ' + view.size : 'Check for newer'}
              </button>
              <button
                className={button}
                title="First loaded message"
                aria-label="First loaded message"
                onClick={() => list.current?.scrollTo({ top: 0 })}
              >
                <ArrowUpToLine size={15} /><span className="hidden lg:inline">First loaded</span>
              </button>
              <button
                className={button}
                title="Last loaded message"
                aria-label="Last loaded message"
                onClick={() => list.current?.scrollTo({ top: list.current.scrollHeight })}
              >
                <ArrowDownToLine size={15} /><span className="hidden lg:inline">Last loaded</span>
              </button>
              <button className={button} onClick={centerRow} aria-label="Center selected" title="Center selected">
                <Crosshair size={14} />
                <span className="hidden lg:inline">Center selected</span>
              </button>
            </>
          )}
        </nav>
        {view && selected && last && (
          <section className="app-chat-feed message-detail single-stream mx-auto min-h-0 w-full flex-1 bg-[#090909]">
            <div
              ref={list}
              aria-busy={busy}
              className="app-chat-feed-body h-full space-y-1.5 overflow-y-auto [overflow-anchor:none]"
            >
              {view.messages.map((m) => (
                <ChatMessageItem
                  key={m.id}
                  message={m}
                  hideStream
                  compact
                  tight
                  highlighted={m.id === view.center}
                  sameAuthor={Boolean(markAuthor && identity(selected) && identity(m) === identity(selected))}
                  found={Boolean(needle && matchId === m.id)}
                  onClick={event => onMessageClick(m, event)}
                />
              ))}
            </div>
          </section>
        )}
        {!view && busy && (
          <p role="status" className="m-auto text-sm text-slate-400">
            Loading conversation…
          </p>
        )}
      </div>
      {menu}
      {inspected && view && (
        <MessageInspector message={inspected} messages={view.messages}
          onSelect={message => setInspected({ ...message, stream: view.stream })}
          onViewContext={showAround} onClose={() => setInspected(null)} />
      )}
    </dialog>
  );
}

function GroupedMessages({
  groups,
  hideStream,
  groupSummary,
  compact,
  tight,
  onMessageClick,
}: {
  groups: Array<{ key: string; label: string; messages: ChatFeedMessage[] }>;
  groupSummary: HTMLElement | null;
  hideStream: boolean;
  compact: boolean;
  tight: boolean;
  onMessageClick: (message: ChatFeedMessage, event: MouseEvent<HTMLElement>) => void;
}) {
  return (
    <div className={clsx(tight ? 'space-y-3' : 'space-y-4')}>
      {groups.map((group, index) => (
        <section key={group.key} className="space-y-1.5">
          {index === 0 && groupSummary ? createPortal(
            <span>Newest group · {group.label} · {formatNumber(group.messages.length)} messages</span>,
            groupSummary,
          ) : (
            <div className="feed-group sticky top-0 z-[1] flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-white/10 bg-[#101010]/95 px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-300 shadow-lg shadow-black/20 backdrop-blur">
              <span>{group.label}</span>
              <span className="text-slate-500">{formatNumber(group.messages.length)} messages</span>
            </div>
          )}
          <div className="space-y-1.5">
            {group.messages.map((message) => (
              <ChatMessageItem
                key={`${message.id}-${message.capturedAt}`}
                message={message}
                hideStream={hideStream}
                compact={compact}
                tight={tight}
                onClick={event => onMessageClick(message, event)}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function PinnedMessage({
  message,
  hideStream,
  compact,
  tight,
  onClick,
}: {
  onClick: (event: MouseEvent<HTMLElement>) => void;
  hideStream: boolean;
  message: ChatFeedMessage;
  compact: boolean;
  tight: boolean;
}) {
  return (
    <div
      className={clsx(
        'feed-pinned rounded-xl bg-violet-500/10 shadow-inner shadow-violet-950/30',
        tight ? 'px-3 py-2' : 'px-4 py-3',
      )}
    >
      <div
        className={clsx(
          'flex items-center gap-3 font-semibold text-violet-300',
          tight ? 'mb-2 text-xs' : 'mb-3 text-sm',
        )}
      >
        <Pin size={tight ? 15 : 18} />
        Pinned
      </div>
      <ChatMessageItem message={message} compact={compact} tight={tight} hideStream={hideStream} pinned onClick={onClick} />
    </div>
  );
}

function ChatMessageItem({
  message,
  compact,
  tight,
  pinned = false,
  highlighted = false,
  sameAuthor = false,
  found = false,
  participantColor,
  hideStream = false,
  onClick,
}: {
  highlighted?: boolean;
  sameAuthor?: boolean;
  found?: boolean;
  participantColor?: string | undefined;
  hideStream?: boolean;
  message: ChatFeedMessage;
  compact: boolean;
  tight: boolean;
  pinned?: boolean;
  onClick?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
}) {
  const messageType = normalizeType(message.messageType);
  const isSuperChat = messageType === 'SUPERCHAT';
  const Component = onClick ? 'button' : 'div';
  const authorName = message.authorName || message.author?.displayName || 'System';
  const avatarUrl = message.author?.avatarUrl ?? message.authorAvatarUrl;
  const streamLabel = hideStream ? '' : getStreamLabel(message);

  return (
    <Component
      aria-haspopup="dialog"
      data-message-id={message.id}
      data-kind={messageType}
      data-same-author={sameAuthor || undefined}
      data-found={found || undefined}
      style={participantColor ? { '--participant': participantColor } as React.CSSProperties : undefined}
      aria-current={highlighted ? 'true' : undefined}
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={streamLabel || undefined}
      className={clsx(
        'chat-entry grid w-full items-start rounded-xl text-left transition',
        tight ? 'grid-cols-[30px_1fr] gap-2.5 px-2 py-1.5' : 'grid-cols-[36px_1fr] gap-3',
        !tight && (compact ? 'px-2.5 py-2' : 'px-3 py-2.5'),
        onClick && 'hover:bg-white/[0.06] focus:outline-none focus:ring-2 focus:ring-violet-400/60',
        !pinned && !isSuperChat && 'bg-transparent',
        !pinned && !isSuperChat && onClick && 'hover:shadow-inner',
        isSuperChat &&
          'border border-emerald-400/40 bg-emerald-500/12 shadow-[inset_0_0_28px_rgba(16,185,129,0.10)]',
        pinned && 'px-0 py-0',
      )}
    >
      <Avatar name={authorName} url={avatarUrl} compact={compact} tight={tight} />
      <div className="chat-entry-body min-w-0">
        <div
          className={clsx(
            'chat-entry-meta flex flex-wrap items-center gap-y-0.5',
            tight ? 'gap-x-2' : 'gap-x-3 gap-y-1',
          )}
        >
          <span className="chat-stamp contents">
            <span
              className={clsx(tight ? 'text-xs' : 'text-sm', 'chat-entry-time text-slate-400')}
              title={formatDate(message.capturedAt)}
            >
              {formatChatTime(message.capturedAt)}
            </span>
            {streamLabel && (
              <span
                className={clsx(
                  'chat-entry-source truncate',
                  streamColor(message.stream?.videoId || message.videoId || streamLabel),
                )}
                title={streamLabel}
              >
                <span className="sr-only">Stream </span>
                <bdi>{streamLabel}</bdi>
              </span>
            )}
          </span>
          <span className="chat-entry-author contents">
            <span
              title={authorName}
              className={clsx(
                'min-w-0 truncate font-medium',
                tight
                  ? 'max-w-[8.5rem] text-[13px] sm:max-w-[12rem]'
                  : compact
                    ? 'max-w-[8.5rem] text-sm sm:max-w-[11rem]'
                    : 'max-w-[11rem] text-base sm:max-w-[15rem]',
              )}
            >
              {authorName}
            </span>
            <MessageBadges message={message} />
            {isSuperChat ? <SuperChatBadge message={message} /> : null}
          </span>
        </div>
        <MessageContent
          message={message}
          messageType={messageType}
          compact={compact}
          tight={tight}
        />
      </div>
    </Component>
  );
}

function MessageContent({
  message,
  messageType,
  compact,
  tight,
}: {
  message: ChatFeedMessage;
  messageType: string;
  compact: boolean;
  tight: boolean;
}) {
  const parts = getMessageParts(message);
  const fallback = message.messageText || systemMessageText(messageType);

  return (
    <p
      className={clsx(
        'break-words text-slate-100 [unicode-bidi:plaintext] whitespace-pre-wrap',
        tight ? 'mt-0.5 text-[13px] leading-snug' : 'mt-1 leading-relaxed',
        !tight && (compact ? 'text-sm' : 'text-[14px]'),
      )}
      dir="auto"
    >
      {parts.length > 0
        ? parts.map((part, index) =>
            part.type === 'emoji' && part.src ? (
              <img
                key={`${part.type}-${index}-${part.src}`}
                src={part.src}
                alt={part.alt ?? part.text}
                title={part.alt ?? part.text}
                className="mx-0.5 inline-block h-[1.35em] w-[1.35em] align-[-0.25em]"
                loading="lazy"
              />
            ) : (
              <span key={`${part.type}-${index}`}>{part.text}</span>
            ),
          )
        : fallback}
    </p>
  );
}

function Avatar({
  name,
  url,
  compact,
  tight,
}: {
  name: string;
  url?: string | null | undefined;
  compact: boolean;
  tight: boolean;
}) {
  const size = tight ? 'h-7 w-7' : compact ? 'h-8 w-8' : 'h-9 w-9';
  const [failedUrl, setFailedUrl] = useState<string>();
  if (url && failedUrl !== url) {
    return (
      <img
        src={url}
        onError={() => setFailedUrl(url)}
        alt=""
        className={clsx(size, 'rounded-full object-cover ring-1 ring-white/10')}
      />
    );
  }

  return (
    <span
      className={clsx(
        size,
        'flex items-center justify-center rounded-full bg-gradient-to-br from-slate-600 to-slate-700 text-sm font-semibold text-white ring-1 ring-white/10',
      )}
    >
      {Array.from(name.trim().replace(/^@/, ''))[0]?.toUpperCase() || '?'}
    </span>
  );
}

function MessageBadges({ message }: { message: ChatFeedMessage }) {
  const type = normalizeType(message.messageType);
  const badges = badgeTypes(message.badges);
  const values = new Set<string>();

  if (type === 'MODERATOR') values.add('MOD');
  if (type === 'OWNER') values.add('OWNER');
  if (type === 'MEMBERSHIP') values.add('MEMBER');
  if (badges.has('moderator')) values.add('MOD');
  if (badges.has('owner')) values.add('OWNER');
  if (badges.has('member')) values.add('MEMBER');

  return (
    <>
      {Array.from(values).map((value) => (
        <span
          key={value}
          className={clsx(
            'rounded-md px-2 py-0.5 text-[11px] font-bold uppercase',
            value === 'MEMBER' && 'bg-emerald-500/20 text-emerald-300',
            value === 'MOD' && 'bg-violet-500/30 text-violet-200',
            value === 'OWNER' && 'bg-amber-400/25 text-amber-200',
          )}
        >
          {value}
        </span>
      ))}
    </>
  );
}

function SuperChatBadge({ message }: { message: ChatFeedMessage }) {
  const amount = message.amount
    ? `${message.currency ?? ''}${formatNumber(message.amount)}`
    : 'Super Chat';
  return (
    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-400/15 px-2 py-0.5 text-xs font-bold text-emerald-300">
      <Star size={13} fill="currentColor" />
      {amount}
    </span>
  );
}

function normalizeType(type: string | null | undefined) {
  return String(type ?? 'NORMAL').toUpperCase();
}

function getMessageParts(message: ChatFeedMessage): ChatMessagePart[] {
  const rawPayload = message.rawPayload;
  if (!rawPayload || typeof rawPayload !== 'object' || !('messageParts' in rawPayload)) {
    return [];
  }

  const parts = (rawPayload as { messageParts?: unknown }).messageParts;
  if (!Array.isArray(parts)) return [];

  return parts
    .map((part): ChatMessagePart | null => {
      if (!part || typeof part !== 'object') return null;
      const candidate = part as Record<string, unknown>;
      const type = candidate.type === 'emoji' ? 'emoji' : 'text';
      const text = typeof candidate.text === 'string' ? candidate.text : '';
      if (!text && type !== 'emoji') return null;

      return {
        type,
        text: text || '[emoji]',
        alt: typeof candidate.alt === 'string' ? candidate.alt : null,
        src: typeof candidate.src === 'string' ? candidate.src : null,
        emojiId: typeof candidate.emojiId === 'string' ? candidate.emojiId : null,
      };
    })
    .filter((part): part is ChatMessagePart => Boolean(part));
}

function formatChatTime(value: string) {
  return formatTime(value);
}

function groupMessagesByDate(messages: ChatFeedMessage[]) {
  const grouped = new Map<
    string,
    { key: string; label: string; sortTime: number; messages: ChatFeedMessage[] }
  >();
  const sortedMessages = [...messages].sort(
    (a, b) => messageTime(a) - messageTime(b) || a.id.localeCompare(b.id),
  );

  for (const message of sortedMessages) {
    const key = pakistanDateKey(message.capturedAt) ?? 'unknown-date';
    const validDate = key !== 'unknown-date';
    const sortTime = validDate ? Number(key.replaceAll('-', '')) : Number.NEGATIVE_INFINITY;
    const label = validDate ? formatMessageDate(message.capturedAt) : 'Unknown date';

    const group = grouped.get(key) ?? { key, label, sortTime, messages: [] };
    group.messages.push(message);
    grouped.set(key, group);
  }

  return Array.from(grouped.values()).sort((a, b) => b.sortTime - a.sortTime);
}

function groupMessagesByOrderWindow(messages: ChatFeedMessage[], hours: number, anchor: string) {
  const windowMs = Math.max(1, hours) * 60 * 60 * 1000;
  const anchorTime = new Date(anchor).getTime();
  const validAnchor = Number.isFinite(anchorTime) ? anchorTime : Date.now();
  const grouped = new Map<number, ChatFeedMessage[]>();

  for (const message of messages) {
    const time = messageTime(message);
    const index = Number.isFinite(time)
      ? Math.max(0, Math.floor(Math.max(0, validAnchor - time) / windowMs))
      : Number.MAX_SAFE_INTEGER;
    const group = grouped.get(index) ?? [];
    group.push(message);
    grouped.set(index, group);
  }

  return Array.from(grouped.entries())
    .sort(([first], [second]) => first - second)
    .map(([index, groupMessages]) => {
      const start = validAnchor - (index + 1) * windowMs;
      const end = validAnchor - index * windowMs;
      const label = formatOrderWindowLabel(start, end, hours);
      return {
        key: String(index),
        label,
        messages: groupMessages.sort(
          (a, b) => messageTime(a) - messageTime(b) || a.id.localeCompare(b.id),
        ),
      };
    });
}

function formatOrderWindowLabel(start: number, end: number, hours: number) {
  const inclusiveEnd = end - 1;
  const startDate = pakistanDateKey(new Date(start));
  const endDate = pakistanDateKey(new Date(inclusiveEnd));

  if (hours <= 12) {
    const startTime = formatOrderWindowTime(start);
    const endTime = formatOrderWindowTime(end);
    if (startDate === endDate) return `${startTime} – ${endTime}`;
    return `${formatCalendarDate(new Date(start))} · ${startTime} – ${formatCalendarDate(new Date(inclusiveEnd))} · ${endTime}`;
  }

  const startLabel = formatCalendarDate(new Date(start));
  const endLabel = formatCalendarDate(new Date(inclusiveEnd));
  return startDate === endDate ? startLabel : `${startLabel} – ${endLabel}`;
}

function formatOrderWindowTime(value: number) {
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: PAKISTAN_TIME_ZONE,
  }).format(value);
}

function messageTime(message: ChatFeedMessage) {
  const time = new Date(message.capturedAt).getTime();
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

function formatMessageDate(value: string) {
  return formatCalendarDate(value);
}

function getStreamLabel(message: ChatFeedMessage) {
  return (
    message.stream?.title?.trim() || message.streamTitle?.trim() ||
    message.stream?.videoId || message.videoId || ''
  );
}

const streamColors = [
  'bg-sky-400/15 text-sky-200',
  'bg-rose-400/15 text-rose-200',
  'bg-amber-400/15 text-amber-200',
  'bg-indigo-400/15 text-indigo-200',
  'bg-teal-400/15 text-teal-200',
  'bg-violet-400/15 text-violet-200',
];

// Use the video ID so filtering, reordering and renaming keep the same color.
export function streamColor(key: string) {
  let hash = 0;
  for (const char of key) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return streamColors[hash % streamColors.length];
}

function badgeTypes(rawBadges: unknown) {
  const types = new Set<string>();
  if (!Array.isArray(rawBadges)) return types;

  for (const badge of rawBadges) {
    if (badge && typeof badge === 'object' && 'type' in badge) {
      const type = String((badge as { type?: unknown }).type ?? '').toLowerCase();
      if (type) types.add(type);
    }
  }

  return types;
}

function systemMessageText(type: string) {
  return type === 'SYSTEM' ? 'System message' : '';
}

export function MessageInspector({ message, onClose, messages, onSelect, onViewContext }: {
  message: ChatFeedMessage;
  onViewContext?: (message: ChatFeedMessage) => void;
  onClose: () => void;
  messages: ChatFeedMessage[];
  onSelect: (message: ChatFeedMessage) => void;
}) {
  const [context, setContext] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [focusHost, setFocusHost] = useState<HTMLSpanElement | null>(null);
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  const showContext = () => onViewContext ? onViewContext(message) : setContext(true);
  const channelId = message.authorChannelId || message.author?.authorChannelId;
  const authorId = message.authorId || message.author?.id;
  const videoId = message.videoId || message.stream?.videoId;
  const channelUrl = getPublicChannelUrl(message);
  const badges = getVisibleBadges(message);
  const index = messages.findIndex(row => row.id === message.id);
  const previous = index > 0 ? messages[index - 1] : undefined;
  const next = index >= 0 ? messages[index + 1] : undefined;
  const username = message.authorName || message.author?.displayName;
  const [summary, setSummary] = useState<{ total: number; tracked: boolean } | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    setSummary(null);
    if (authorId) void apiFetch<{ total: number; tracked: boolean }>('/users/' + authorId + '/summary')
      .then(data => { if (active) setSummary(data); }).catch(() => {});
    return () => { active = false; };
  }, [authorId]);
  async function track() {
    setSaving(true);
    try {
      await apiFetch('/users/updates', { method: 'POST', body: JSON.stringify({ authorId }) });
      if (panel.current?.dataset.author === authorId) setSummary(old => old && ({ ...old, tracked: true }));
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Could not add participant');
    } finally { setSaving(false); }
  }
  const copyText = message.messageText || getMessageParts(message).map(p => p.alt || p.text).join('');

  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !context && !document.querySelector('dialog[open]')) onClose();
    }
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [context, onClose]);

  useEffect(() => {
    setFeedback('');
  }, [message.id]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(''), 2000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  async function copy(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback(label + ' copied');
    } catch {
      setFeedback('Select the text and press Ctrl+C to copy.');
    }
  }

  return (
    <aside ref={panel} data-author={authorId} tabIndex={-1} aria-labelledby={titleId} className="message-inspector">
      <header>
        <MessageCircle size={17} className="text-blue-600 dark:text-blue-400" />
        <h2 id={titleId} className="mr-auto text-sm font-semibold">Message Inspector</h2>
        <span ref={setFocusHost} />
        <button aria-label="Previous message" title="Previous message" disabled={!previous}
          onClick={() => previous && onSelect(previous)}><ArrowUp size={16} /></button>
        <button aria-label="Next message" title="Next message" disabled={!next}
          onClick={() => next && onSelect(next)}><ArrowDown size={16} /></button>
        <span className="mx-1 h-4 border-l border-slate-200 dark:border-slate-700" />
        <button aria-label="Close inspector" title="Close (Esc)" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="min-h-0 overflow-y-auto" key={message.id}>
        <div className="px-3 pb-4 pt-3">
          <ChatFeed
            title="Selected message"
            streamName={getStreamLabel(message)}
            focusHost={focusHost}
            className="inspector-preview mb-3"
            messages={[message]}
            compact
            showHeader={false}
            onInspect={() => panel.current?.focus()}
            onViewContext={showContext}
          />
          <div className="flex flex-wrap gap-2">
            <button type="button" className="inspector-primary flex-auto disabled:cursor-default disabled:opacity-40"
              disabled={!username} onClick={() => username && copy(username, 'Username')}>
              <Copy size={14} /> Copy username
            </button>
            <button type="button" className="inspector-secondary flex-auto" disabled={!copyText} onClick={() => copy(copyText, 'Message')}>
              <Copy size={14} /> Copy message
            </button>
          </div>
          <div role="status" className="inspector-muted text-xs empty:hidden mt-2">{feedback}</div>
        </div>
        <dl className="inspector-details">
          <dt><UserRound size={14} />Participant</dt>
          <dd className="flex flex-wrap items-center gap-1.5">
            <bdi className="min-w-0 font-medium">{username || 'System'}</bdi>
            {channelUrl && (
              <a href={channelUrl} target="_blank" rel="noreferrer" title="Open YouTube Channel"
                aria-label="Open YouTube Channel" className="inspector-channel">
                <ExternalLink size={15} />
              </a>
            )}
            {badges.map(badge => <span key={badge} className="rounded bg-violet-500/10 px-1.5 py-0.5 text-xs">{badge}</span>)}
          </dd>
          {authorId && <><dt>Total messages</dt>
            <dd className="flex flex-wrap items-center gap-2">
              {summary ? formatNumber(summary.total) : '—'}
              <button className="inspector-secondary text-xs" disabled={saving || summary?.tracked} onClick={track}>
                {summary?.tracked ? 'In Users Update' : saving ? 'Adding…' : 'Add to Users Update'}
              </button>
            </dd></>}
          <dt>Captured</dt>
          <dd><time dateTime={message.capturedAt}>{formatDate(message.capturedAt)}</time></dd>
          <dt><Radio size={14} />Stream</dt>
          <dd>
            <span className="font-medium">{getStreamLabel(message) || 'Unavailable'}</span>
            {videoId && getStreamLabel(message) !== videoId && <span className="inspector-muted ml-2 select-all text-xs">{videoId}</span>}
          </dd>
          <dt><UserRound size={14} />Channel ID</dt>
          <dd className="flex items-center gap-1">
            {channelId ? (
              <>
                <code className="select-all break-all text-xs" title="Channel ID confirmed">{channelId}</code>
                <button className="inspector-icon" aria-label="Copy channel ID" title="Copy channel ID"
                  onClick={() => copy(channelId, 'Channel ID')}><Copy size={13} /></button>
              </>
            ) : <span className="inspector-muted">Unavailable</span>}
          </dd>
        </dl>
        {authorId && (
          <a className="inspector-profile" href={'/users?authorId=' + encodeURIComponent(authorId)}>
            <UsersRound size={15} /> View in User Intelligence <ArrowRight size={15} className="ml-auto" />
          </a>
        )}
      </div>
      {context && <MessageContext initialId={message.id} close={() => setContext(false)} />}
    </aside>
  );
}

function getVisibleBadges(message: ChatFeedMessage) {
  if (!Array.isArray(message.badges)) return [];
  const labels = new Set<string>();

  for (const badge of message.badges) {
    if (!isRecord(badge)) continue;
    const label = typeof badge.label === 'string' && badge.label.trim() ? badge.label.trim() : null;
    const type = typeof badge.type === 'string' && badge.type.trim() ? badge.type.trim() : null;
    if (label) labels.add(label);
    else if (type) labels.add(type.charAt(0).toUpperCase() + type.slice(1));
  }

  return Array.from(labels);
}

function getPublicChannelUrl(message: ChatFeedMessage) {
  const id = message.authorChannelId || message.author?.authorChannelId;
  if (id) return 'https://www.youtube.com/channel/' + encodeURIComponent(id);
  if (!isRecord(message.rawPayload)) return youtubeHandleUrl(message.authorName);
  const rawAuthorUrl = message.rawPayload.rawAuthorUrl;
  if (typeof rawAuthorUrl !== 'string' || !rawAuthorUrl.trim())
    return youtubeHandleUrl(message.authorName);

  try {
    const parsed = new URL(rawAuthorUrl, 'https://www.youtube.com');
    const host = parsed.hostname.replace(/^www\./, '');
    const isYoutube = host === 'youtube.com' || host === 'm.youtube.com';
    const isChannelPath =
      parsed.pathname.startsWith('/channel/') ||
      parsed.pathname.startsWith('/@') ||
      parsed.pathname.startsWith('/c/') ||
      parsed.pathname.startsWith('/user/');

    if (!isYoutube || !isChannelPath) return youtubeHandleUrl(message.authorName);
    return `https://www.youtube.com${parsed.pathname}`;
  } catch {
    return youtubeHandleUrl(message.authorName);
  }
}

function youtubeHandleUrl(authorName: string) {
  if (!authorName.trim().startsWith('@')) return null;
  const handle = authorName.trim().replace(/^@+/, '');
  if (!handle) return null;
  return `https://www.youtube.com/@${encodeURIComponent(handle)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function useMessageActions(
  inspect: (message: ChatFeedMessage) => void,
  context: (message: ChatFeedMessage) => void,
) {
  const [choice, setChoice] = useState<{ message: ChatFeedMessage; x: number; top: number; bottom: number } | null>(null);
  const ref = useRef<HTMLDialogElement>(null);

  function onMessageClick(message: ChatFeedMessage, event: MouseEvent<HTMLElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setChoice({
      message,
      x: event.detail ? event.clientX : rect.left + rect.width / 2,
      top: rect.top,
      bottom: rect.bottom,
    });
  }

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !choice) return;
    dialog.showModal();
    function position() {
      if (!dialog || !choice) return;
      const { offsetWidth: width, offsetHeight: height } = dialog;
      const top = choice.bottom + 5 + height <= window.innerHeight - 8
        ? choice.bottom + 5 : choice.top - height - 5;
      dialog.style.left = Math.max(8, Math.min(choice.x - width / 2, window.innerWidth - width - 8)) + 'px';
      dialog.style.top = Math.max(8, Math.min(top, window.innerHeight - height - 8)) + 'px';
    }
    position();
    window.addEventListener('resize', position);
    return () => {
      window.removeEventListener('resize', position);
      dialog.close();
    };
  }, [choice]);

  function dismiss() {
    ref.current?.close();
    setChoice(null);
  }

  const menu = choice && (
    <dialog ref={ref} className="message-actions" aria-label="Message actions"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); dismiss(); }}
      onKeyDown={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <div className="flex items-center gap-1">
        <button type="button" onClick={() => { dismiss(); inspect(choice.message); }}>
          <Search size={14} /> Inspector
        </button>
        <button type="button" onClick={() => { dismiss(); context(choice.message); }}>
          <MessagesSquare size={14} /> Context
        </button>
        <button type="button" aria-label="Close message actions" title="Close" onClick={dismiss}>
          <X size={14} />
        </button>
      </div>
    </dialog>
  );
  return { onMessageClick, menu };
}
