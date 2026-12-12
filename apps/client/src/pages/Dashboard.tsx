import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { apiCreateWorkflow, apiGetPaperPortfolio, apiListWorkflows, apiPublishWorkflow, apiSignout, apiTradingStatus, type PaperPortfolio, type TradingStatus, type Workflow } from '@/lib/http';

function dollars(value: string | null | undefined) {
  if (value === null || value === undefined) return 'Unavailable';
  const amount = Number(value);
  return Number.isFinite(amount) ? amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }) : 'Unavailable';
}

export default function Dashboard() {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tradingStatus, setTradingStatus] = useState<TradingStatus | null>(null);
  const [portfolio, setPortfolio] = useState<PaperPortfolio | null>(null);
  const [portfolioError, setPortfolioError] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    apiListWorkflows()
      .then(setWorkflows)
      .catch(() => setError('Could not load workflows. Please try again.'))
      .finally(() => setLoading(false));
    apiTradingStatus().then(setTradingStatus).catch(() => setError('Could not load trading status. Please try again.'));
    apiGetPaperPortfolio().then(setPortfolio).catch(() => setPortfolioError(true));
  }, []);

  async function createDemo() {
    setCreatingDemo(true);
    try {
      const triggerId = crypto.randomUUID();
      const actionId = crypto.randomUUID();
      const created = await apiCreateWorkflow({ name: 'BTC demo · 10-second accumulation', enabled: false, nodes: [
        { id: triggerId, nodeId: 'timer', type: 'timer', position: { x: 80, y: 180 }, data: { kind: 'TRIGGER', metadata: { time: 10, maxRuns: 6 } } },
        { id: actionId, nodeId: 'lighter', type: 'lighter', position: { x: 360, y: 180 }, data: { kind: 'ACTION', metadata: { type: 'LONG', qty: 0.0001, symbol: 'BTC' } } },
      ], edges: [{ id: `${triggerId}-${actionId}`, source: triggerId, target: actionId }] });
      await apiPublishWorkflow(created.id, 0);
      navigate(`/workflow/${created.id}`);
    } catch { setError('Could not create the BTC demo. Please retry.'); setCreatingDemo(false); }
  }

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-6 text-slate-950 sm:px-6 lg:px-10 lg:py-9">
      <div className="mx-auto max-w-7xl">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-teal-700">Node Trading · Local paper</p><h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Trading workspace</h1><p className="mt-2 text-sm text-slate-500">Build a workflow, watch its paper fills, and manage positions from the chart.</p></div>
        <div className="flex flex-wrap gap-2">
        <Link to="/create-workflow" className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-slate-700">
          New Workflow
        </Link>
        <button disabled={creatingDemo} onClick={() => void createDemo()} className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm font-semibold text-teal-950 shadow-sm transition hover:bg-teal-100 disabled:opacity-50">{creatingDemo ? 'Creating demo…' : 'Create BTC demo'}</button>
        <Link to="/paper-portfolio" className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-100">
          Paper portfolio
        </Link>
        <button onClick={() => { void apiSignout().catch(() => undefined).finally(() => navigate('/auth')); }} className="rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 transition hover:bg-slate-100">
          Sign out
        </button>
        </div>
      </div>

      <div className="mb-6 grid gap-3 sm:grid-cols-3"><div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Workflows</p><p className="mt-2 text-3xl font-semibold tracking-tight">{workflows.length}</p></div><div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Active automations</p><p className="mt-2 text-3xl font-semibold tracking-tight">{workflows.filter((workflow) => workflow.enabled).length}</p></div><div className="rounded-2xl border border-teal-200 bg-teal-50 p-5 shadow-sm"><p className="text-xs font-semibold uppercase tracking-wide text-teal-800">Trading mode</p><p className="mt-2 text-lg font-semibold text-teal-950">Paper simulator · {tradingStatus?.ready ? 'Market data ready' : tradingStatus ? 'Waiting for fresh quotes' : 'Loading status...'}</p>{tradingStatus?.killSwitch && <p role="status" className="mt-1 text-xs font-semibold text-red-700">Emergency stop is active.</p>}<p className="mt-1 text-xs text-teal-900">Kraken spot reference prices. Orders and fills stay simulated.</p></div></div>

      <section className="mb-8 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="mb-4 flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Paper account</h2><Link to="/paper-portfolio" className="text-sm underline">View portfolio</Link></div>
        {portfolioError ? <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Portfolio summary unavailable. Open the portfolio page to retry.</p> : <div className="grid gap-4 sm:grid-cols-3"><div className="rounded-xl bg-slate-50 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Total equity</p><p className="mt-2 text-2xl font-semibold tracking-tight">{portfolio ? dollars(portfolio.account.totalEquity) : 'Loading…'}</p></div><div className="rounded-xl bg-slate-50 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Available buying power</p><p className="mt-2 text-2xl font-semibold tracking-tight">{portfolio ? dollars(portfolio.account.availableBuyingPower) : 'Loading…'}</p></div><div className="rounded-xl bg-slate-50 p-4"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Unrealized P/L</p><p className={`mt-2 text-2xl font-semibold tracking-tight ${portfolio?.account.unrealizedPnl && Number(portfolio.account.unrealizedPnl) >= 0 ? 'text-emerald-700' : 'text-slate-950'}`}>{portfolio ? dollars(portfolio.account.unrealizedPnl) : 'Loading…'}</p></div></div>}
        {portfolio && !portfolio.account.marksFresh && <p className="mt-3 flex items-center gap-2 text-xs text-amber-800"><span className="h-2 w-2 rounded-full bg-amber-500" />Current P/L is unavailable until held assets have fresh quotes.</p>}
      </section>

      {error ? (
        <div className="flex items-center gap-3 text-sm text-red-600">
          <p>{error}</p>
          <button type="button" className="underline" onClick={() => window.location.reload()}>Retry</button>
        </div>
      ) : loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-slate-500">Loading your workflows...</div>
      ) : workflows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center shadow-sm"><span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-teal-50 text-xl font-semibold text-teal-700">N</span><p className="mt-4 text-lg font-semibold">Your workspace is ready</p><p className="mx-auto mt-2 max-w-md text-sm leading-6 text-slate-500">Create a workflow from scratch or start with the six-run BTC paper demo. The demo stays paused until you enable it.</p><div className="mt-5 flex flex-wrap justify-center gap-2"><Link to="/create-workflow" className="rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white">Create workflow</Link><button disabled={creatingDemo} onClick={() => void createDemo()} className="rounded-lg border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm font-semibold text-teal-950 disabled:opacity-50">{creatingDemo ? 'Creating demo…' : 'Create BTC demo'}</button></div></div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {workflows.map((wf) => (
            <Link
              key={wf._id}
              to={`/workflow/${wf._id}`}
              className="group rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-teal-600 focus:ring-offset-2"
            >
              <div className="flex items-start justify-between gap-3"><div><p className="font-semibold text-slate-900">{wf.name || 'Untitled workflow'}</p><p className="mt-1 text-sm text-slate-500">{wf.nodes.length} nodes <span className="mx-1 text-slate-300">·</span> {wf.edges.length} connections</p></div><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${wf.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{wf.enabled ? 'Active' : 'Paused'}</span></div><p className="mt-5 text-sm font-medium text-teal-700 group-hover:text-teal-900">Open workflow <span aria-hidden="true">→</span></p>
            </Link>
          ))}
        </div>
      )}
      </div>
    </div>
  );
}
