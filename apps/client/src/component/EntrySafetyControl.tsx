import { useEffect, useState } from 'react';
import { apiError, apiGetPaperPortfolio, apiPauseEntries, apiRecheckEntries } from '@/lib/http';
import { subscribePaperStream } from '@/lib/paper-stream';

export function EntrySafetyControl() {
  const [paused, setPaused] = useState<boolean | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    const refresh = () => { void apiGetPaperPortfolio().then((value) => { if (active) { setPaused(value.account.entriesPaused === true); setReason([value.account.pauseReason, ...(value.account.reconciliationErrors ?? [])].filter(Boolean).join(' · ')); } }).catch(() => { if (active) setPaused(null); }); };
    refresh();
    const unsubscribe = subscribePaperStream((kind) => { if (kind === 'snapshot' || kind === 'change') refresh(); });
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener('paper-state-changed', refresh);
    return () => { active = false; unsubscribe(); window.clearInterval(timer); window.removeEventListener('paper-state-changed', refresh); };
  }, []);
  async function act(resume: boolean) {
    if (!resume && !window.confirm('Pause new entries and cancel open entry orders? Protective stops and reduce-only exits remain available.')) return;
    setBusy(true); setMessage('');
    try {
      if (resume) { await apiRecheckEntries(true); setPaused(false); setReason(''); setMessage('Reconciliation passed. New entries resumed.'); }
      else { await apiPauseEntries(); setPaused(true); setMessage('New entries paused. Protective exits remain available.'); }
    } catch (error) { setMessage(apiError(error, 'Safety operation failed. Recheck account state before resuming.')); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-950" role="status">
    <span>{paused === null ? 'Account safety status unavailable' : paused ? `Entries paused${reason ? `: ${reason}` : ''}` : 'Paper account · protective exits remain active'} {message}</span>
    <button className="rounded border border-amber-600 px-3 py-1 font-semibold disabled:opacity-50" disabled={busy || paused === null} onClick={() => void act(paused === true)}>{busy ? 'Checking…' : paused ? 'Recheck and resume entries' : 'Emergency pause entries'}</button>
  </div>;
}
