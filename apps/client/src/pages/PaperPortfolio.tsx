import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiError, apiGetPaperPortfolio, apiResetPaperPortfolio, type PaperPortfolio } from '@/lib/http';

function dollars(value: string | null | undefined) {
  if (value === null || value === undefined) return 'Unavailable';
  const amount = Number(value);
  return Number.isFinite(amount) ? amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }) : 'Unavailable';
}

function displayTime(value: string | null | undefined) {
  if (!value) return 'No quote received yet';
  return new Date(value).toLocaleString();
}

export default function PaperPortfolioPage() {
  const [portfolio, setPortfolio] = useState<PaperPortfolio | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const value = await apiGetPaperPortfolio();
      setPortfolio(value);
      setError(null);
    } catch (cause) {
      setError(apiError(cause, 'Could not load the paper portfolio.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function reset() {
    if (!window.confirm('Archive this paper portfolio and start a fresh $10,000 cycle? Existing executions and portfolio history will remain available.')) return;
    setResetting(true);
    try {
      await apiResetPaperPortfolio();
      await refresh();
    } catch (cause) {
      setError(apiError(cause, 'Could not reset the paper portfolio.'));
    } finally {
      setResetting(false);
    }
  }

  const status = portfolio?.marketData.status ?? 'connecting';
  const statusLabel = status === 'healthy' ? 'Current quotes' : status === 'stale' ? 'Quotes stale' : status === 'unavailable' ? 'Feed unavailable' : 'Connecting';

  return <main className="mx-auto max-w-6xl space-y-6 p-6 md:p-10">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <Link to="/dashboard" className="text-sm text-slate-600 underline">← Dashboard</Link>
        <h1 className="mt-2 text-3xl font-semibold">Paper portfolio</h1>
        <p className="mt-1 text-sm text-slate-600">Simulated trades only. Prices and fills are estimates; no broker orders are placed.</p>
      </div>
      <button type="button" onClick={() => void reset()} disabled={resetting || loading} className="rounded-lg border bg-white px-4 py-2 text-sm disabled:opacity-50">
        {resetting ? 'Resetting…' : 'Reset portfolio'}
      </button>
    </header>

    {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {loading && !portfolio ? <p className="rounded-xl border bg-white p-6 text-slate-500">Loading portfolio…</p> : portfolio && <>
      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric label="Total equity" value={dollars(portfolio.account.totalEquity)} note={portfolio.account.marksFresh ? 'Current estimate' : 'Unavailable while any held asset quote is stale'} />
        <Metric label="Available buying power" value={dollars(portfolio.account.availableBuyingPower)} note={`Reserved: ${dollars(portfolio.account.reservedBuyingPower)}`} />
        <Metric label="Realized P/L" value={dollars(portfolio.account.realizedPnl)} />
        <Metric label="Unrealized P/L" value={dollars(portfolio.account.unrealizedPnl)} note={portfolio.account.marksFresh ? 'Includes estimated exit fees and slippage' : 'Waiting for fresh quotes'} />
      </section>

      <section className="rounded-xl border bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h2 className="text-lg font-semibold">Market data</h2><p className="text-sm text-slate-600">{portfolio.marketData.source}</p></div>
          <span className={`rounded-full px-3 py-1 text-xs font-medium ${status === 'healthy' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>{statusLabel}</span>
        </div>
        <p className="mt-2 text-sm text-slate-600">Last captured at: {displayTime(portfolio.marketData.capturedAt)} · Maximum quote age: {portfolio.marketData.maxQuoteAgeMs / 1000}s</p>
        {portfolio.marketData.lastError && <p className="mt-2 text-sm text-amber-800">Latest feed issue: {portfolio.marketData.lastError}</p>}
        <p className="mt-2 text-xs text-slate-500">Assumptions: {portfolio.assumptions.feeBps / 100}% estimated fee per fill and {portfolio.assumptions.extraSlippageBps} bps extra slippage. Both are local app wide settings.</p>
      </section>

      <section className="rounded-xl border bg-white p-5">
        <h2 className="mb-3 text-lg font-semibold">Open positions</h2>
        {portfolio.positions.length === 0 ? <p className="text-sm text-slate-500">No open positions.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-sm">
          <thead className="border-b text-xs uppercase text-slate-500"><tr><th className="py-2">Asset</th><th>Side</th><th>Quantity</th><th>Average entry</th><th>Close side mark</th><th>Unrealized P/L</th><th>Quote</th></tr></thead>
          <tbody>{portfolio.positions.map((position, index) => <tr className="border-b last:border-0" key={`${position.asset}-${position.side}-${index}`}>
            <td className="py-3 font-medium">{position.asset}</td><td className="capitalize">{position.side}</td><td>{position.quantity}</td><td>{dollars(position.averageEntryPrice)}</td>
            <td>{position.markPrice ? `${dollars(position.markPrice)}${position.markStatus === 'fresh' ? '' : ' · stale'}` : 'Unavailable'}</td><td>{dollars(position.unrealizedPnl)}</td><td>{position.markCapturedAt ? displayTime(position.markCapturedAt) : 'Stale'}</td>
          </tr>)}</tbody>
        </table></div>}
        <p className="mt-3 text-xs text-slate-500">Long positions are marked to the bid; short positions to the ask. Estimated exit costs are included in P/L.</p>
      </section>

      <section className="rounded-xl border bg-white p-5">
        <h2 className="mb-3 text-lg font-semibold">Paper activity</h2>
        {portfolio.ledger.length === 0 ? <p className="text-sm text-slate-500">No paper fills yet.</p> : <div className="space-y-2">
          {portfolio.ledger.map((event) => {
            const result = event.result ?? {};
            const label = event.kind === 'forced-close' ? 'Forced short close' : event.kind === 'reset' ? 'Portfolio reset' : `${String(result.side ?? event.side ?? '').toUpperCase()} ${String(result.asset ?? event.asset ?? '')}`;
            return <article key={event._id} className="rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2"><strong>{label}</strong><time className="text-xs text-slate-500">{displayTime(event.createdAt)}</time></div>
              {event.kind !== 'reset' && <p className="mt-1 text-slate-700">{String(result.quantity ?? '')} at {dollars(String(result.fillPrice ?? ''))} · estimated fee {dollars(String(result.feeEstimate ?? '0'))} · realized P/L {dollars(String(result.realizedPnl ?? '0'))}</p>}
              {Boolean(event.reason) && <p className="mt-1 text-xs text-amber-800">{String(event.reason)}</p>}
              {event.kind === 'fill' && Boolean(result.capturedAt) && <p className="mt-1 text-xs text-slate-500">Kraken quote captured at {displayTime(String(result.capturedAt))}; bid {dollars(String(result.bid ?? ''))}, ask {dollars(String(result.ask ?? ''))}.</p>}
            </article>;
          })}
        </div>}
      </section>

      <section className="rounded-xl border bg-white p-5">
        <h2 className="mb-3 text-lg font-semibold">Archived portfolio cycles</h2>
        {portfolio.archivedCycles.length === 0 ? <p className="text-sm text-slate-500">No archived cycles. Resetting the portfolio will preserve its summary here.</p> : <div className="space-y-2">
          {portfolio.archivedCycles.map((cycle) => <article key={cycle.cycleId} className="grid gap-1 rounded-lg border p-3 text-sm sm:grid-cols-5">
            <span>Archived {displayTime(cycle.archivedAt)}</span><span>Start {dollars(cycle.seedBalance)}</span><span>Ending cash {dollars(cycle.endingCash)}</span><span>Realized P/L {dollars(cycle.realizedPnl)}</span><span>Fees {dollars(cycle.feesPaid)} · {cycle.openPositions} open position(s)</span>
          </article>)}
        </div>}
      </section>
    </>}
  </main>;
}

function Metric({ label, value, note }: { label: string; value: string; note?: string }) {
  return <div className="rounded-xl border bg-white p-5"><p className="text-sm text-slate-500">{label}</p><p className="mt-2 text-2xl font-semibold">{value}</p>{note && <p className="mt-1 text-xs text-slate-500">{note}</p>}</div>;
}
