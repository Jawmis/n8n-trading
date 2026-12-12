import { getAuthToken } from './http';

type Listener = (kind: string, payload: any) => void;
const listeners = new Set<Listener>();
let controller: AbortController | null = null;
let cursor = '';
let connected = false;
export function subscribePaperStream(listener: Listener) {
  listeners.add(listener);
  listener('connection', { connected });
  if (!controller) { controller = new AbortController(); void connect(controller); }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) { controller?.abort(); controller = null; connected = false; cursor = ''; }
  };
}
function emit(kind: string, payload: unknown) { for (const listener of listeners) listener(kind, payload); }
async function connect(owner: AbortController) {
  let failures = 0;
  while (!owner.signal.aborted) {
    const request = new AbortController();
    const abort = () => request.abort();
    owner.signal.addEventListener('abort', abort, { once: true });
    let watchdog = setTimeout(abort, 12000);
    try {
      const base = import.meta.env.VITE_API_URL || 'http://localhost:3000';
      const response = await fetch(`${base}/paper/events?after=${encodeURIComponent(cursor)}`, {
        headers: { Authorization: `Bearer ${getAuthToken() ?? ''}` }, signal: request.signal,
      });
      if (!response.ok || !response.body) throw new Error('Event stream unavailable');
      connected = true; emit('connection', { connected }); emit('snapshot', {});
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (!owner.signal.aborted) {
        const { value, done } = await reader.read();
        if (done) break;
        clearTimeout(watchdog); watchdog = setTimeout(abort, 12000);
        buffer += decoder.decode(value, { stream: true });
        let boundary: number;
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          const lines = frame.split('\n');
          const id = lines.find((line) => line.startsWith('id: '))?.slice(4);
          const kind = lines.find((line) => line.startsWith('event: '))?.slice(7);
          const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
          if (kind && data) { emit(kind, JSON.parse(data)); if (id) cursor = id; failures = 0; }
        }
      }
    } catch { /* Preserve chart and edits; reconnect using snapshots and cursor. */ }
    finally { clearTimeout(watchdog); request.abort(); owner.signal.removeEventListener('abort', abort); }
    if (owner.signal.aborted) break;
    connected = false; emit('connection', { connected });
    await new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); owner.signal.removeEventListener('abort', done); resolve(); };
      const timer = setTimeout(done, Math.min(1000 * 2 ** failures++, 15000));
      owner.signal.addEventListener('abort', done, { once: true });
    });
  }
}
