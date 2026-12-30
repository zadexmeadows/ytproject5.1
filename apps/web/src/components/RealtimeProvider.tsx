'use client';

import { useEffect } from 'react';
import { API_URL } from '@/lib/api';

export function useRealtime(onEvent: (event: MessageEvent) => void, onOpen?: () => void) {
  useEffect(() => {
    const eventNames = ['chat.message', 'stream.status', 'worker.heartbeat', 'export.status', 'capture.log'];
    let source: EventSource;
    let retry: number | undefined;
    function disconnect() {
      window.clearTimeout(retry);
      source.onerror = null;
      source.onopen = null;
      eventNames.forEach(name => source.removeEventListener(name, onEvent));
      source.close();
    }
    function reconnect() {
      disconnect();
      connect();
    }
    function connect() {
      source = new EventSource(`${API_URL}/realtime/events`, {
        withCredentials: true
      });
      source.onopen = onOpen ?? null;
      source.onerror = () => {
        // Native EventSource retries CONNECTING errors. CLOSED needs a new instance.
        if (source.readyState === EventSource.CLOSED) retry = window.setTimeout(reconnect, 5000);
      };
      eventNames.forEach(name => source.addEventListener(name, onEvent));
    }
    connect();
    // Chrome can keep a stale connection open across a short offline interval.
    window.addEventListener('online', reconnect);
    return () => {
      window.removeEventListener('online', reconnect);
      disconnect();
    };
  }, [onEvent, onOpen]);
}
