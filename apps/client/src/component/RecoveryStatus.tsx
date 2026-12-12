import { useEffect, useState } from 'react';
const runner = import.meta.env.VITE_RUNNER_URL;
type Service = { name: string; status: string; reason: string };
export function RecoveryStatus() {
  const [services, setServices] = useState<Service[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!runner) return;
    let active = true;
    const refresh = async () => {
      try {
        const response = await fetch(`${runner}/status`, { signal: AbortSignal.timeout(2000) });
        if (!response.ok) throw new Error('Runner unavailable');
        const data = await response.json();
        if (active) { setServices(data); setUnavailable(false); }
      } catch { if (active) setUnavailable(true); }
    };
    void refresh(); const timer = window.setInterval(() => void refresh(), 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  if (!runner || (!unavailable && services.every((service) => service.status === 'healthy'))) return null;
  return <div role="status" className="relative z-30 flex flex-wrap items-center justify-between gap-2 border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-900">
    <span>{unavailable ? 'Local runner disconnected. Restart the local runner to recover services.' : services.filter((service) => service.status !== 'healthy').map((service) => `${service.name}: ${service.status}${service.reason ? ` (${service.reason})` : ''}`).join(' · ')}</span>
    {!unavailable && services.some((service) => service.status === 'stopped') && <button className="rounded border px-3 py-1" disabled={busy} onClick={async () => {
      setBusy(true);
      try { const result = await fetch(`${runner}/retry`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000) }); if (!result.ok) throw new Error('Retry failed'); }
      catch { setUnavailable(true); }
      finally { setBusy(false); }
    }}>{busy ? 'Retrying…' : 'Retry stopped services'}</button>}
  </div>;
}
