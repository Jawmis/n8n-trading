import { useEffect, useState } from 'react';
import '../App.css';
import { Link, useNavigate } from 'react-router-dom';
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Boxes, CircleHelp, Clock3, Command, LayoutDashboard, LogOut, Plus, ShieldCheck, WalletCards, Workflow as WorkflowIcon, Zap } from 'lucide-react';
import { apiCreateWorkflow, apiGetPaperPortfolio, apiListWorkflows, apiPublishWorkflow, apiResetPaperPortfolio, apiSignout, apiTradingStatus, type PaperPortfolio, type TradingStatus, type Workflow } from '@/lib/http';

function dollars(value: string | null | undefined) {
  if (value == null) return '—';
  const amount = Number(value);
  return Number.isFinite(amount) ? amount.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }) : '—';
}

export default function DashboardRefresh() {
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tradingStatus, setTradingStatus] = useState<TradingStatus | null>(null);
  const [portfolio, setPortfolio] = useState<PaperPortfolio | null>(null);
  const [portfolioError, setPortfolioError] = useState(false);
  const [creatingDemo, setCreatingDemo] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      const [workflowResult, statusResult, portfolioResult] = await Promise.allSettled([
        apiListWorkflows(), apiTradingStatus(), apiGetPaperPortfolio(),
      ]);
      pending = false;
      if (!active) return;
      if (workflowResult.status === 'fulfilled') { setWorkflows(workflowResult.value); setError(null); }
      else setError('Could not refresh workflows. Please try again.');
      if (statusResult.status === 'fulfilled') setTradingStatus(statusResult.value);
      else setTradingStatus(null);
      if (portfolioResult.status === 'fulfilled') { setPortfolio(portfolioResult.value); setPortfolioError(false); }
      else { setPortfolio(null); setPortfolioError(true); }
      setLoading(false);
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  async function createDemo(resume = false) {
    if (!resume && !window.confirm('Archive this paper account cycle and start fresh with $10,000 before creating the paused BTC demo?')) return;
    setCreatingDemo(true);
    setDemoError(null);
    try {
      if (!resume || !sessionStorage.getItem('guidedDemoStage')) {
        await apiResetPaperPortfolio();
        sessionStorage.removeItem('guidedDemoWorkflowId');
        sessionStorage.setItem('guidedDemoStage', 'create');
      }
      const existingId = sessionStorage.getItem('guidedDemoWorkflowId');
      if (existingId && sessionStorage.getItem('guidedDemoStage') === 'publish') {
        await apiPublishWorkflow(existingId, 0);
        sessionStorage.removeItem('guidedDemoWorkflowId');
        navigate(`/workflow/${existingId}?guidedDemo=1`);
        return;
      }
      const triggerId = crypto.randomUUID(); const actionId = crypto.randomUUID();
      const created = await apiCreateWorkflow({ name: 'BTC demo · 10-second accumulation', enabled: false, nodes: [
        { id: triggerId, nodeId: 'timer', type: 'timer', position: { x: 80, y: 180 }, data: { kind: 'TRIGGER', metadata: { time: 10, maxRuns: 6 } } },
        { id: actionId, nodeId: 'lighter', type: 'lighter', position: { x: 360, y: 180 }, data: { kind: 'ACTION', metadata: { type: 'LONG', qty: 0.0001, symbol: 'BTC' } } },
      ], edges: [{ id: `${triggerId}-${actionId}`, source: triggerId, target: actionId }] });
      sessionStorage.setItem('guidedDemoWorkflowId', created.id);
      sessionStorage.setItem('guidedDemoStage', 'publish');
      await apiPublishWorkflow(created.id, 0);
      sessionStorage.removeItem('guidedDemoWorkflowId');
      sessionStorage.removeItem('guidedDemoStage');
      navigate(`/workflow/${created.id}?guidedDemo=1`);
    } catch { setDemoError('The demo stopped partway through. Retry to continue without resetting the account again.'); setCreatingDemo(false); }
  }

  const activeCount = workflows.filter((workflow) => workflow.enabled).length;
  return <div className="broker-shell">
    <aside className="broker-sidebar">
      <Link to="/dashboard" className="broker-brand"><span className="brand-mark"><Activity size={19} strokeWidth={2.6} /></span><span>Node Trading<span className="brand-period">.</span></span></Link>
      <div className="workspace-switch"><span className="workspace-avatar">P</span><span className="workspace-copy"><b>Personal workspace</b><small>Paper account</small></span><span className="switch-caret">⌄</span></div>
      <div className="side-label">WORKSPACE</div>
      <nav className="side-nav">
        <Link className="side-link selected" to="/dashboard"><LayoutDashboard size={17}/>Overview</Link>
        <Link className="side-link" to="/create-workflow"><WorkflowIcon size={17}/>Automations<span className="nav-count">{workflows.length}</span></Link>
        <Link className="side-link" to="/paper-portfolio"><WalletCards size={17}/>Portfolio</Link>
        <Link className="side-link" to="/paper-portfolio"><BarChart3 size={17}/>Markets</Link>
      </nav>
      <div className="sidebar-bottom"><div className="paper-notice"><span className="notice-icon"><ShieldCheck size={16}/></span><div><b>Paper trading</b><small>Orders are simulated</small></div><span className="online-dot"/></div><button className="side-link signout" onClick={() => { void apiSignout().catch(() => undefined).finally(() => navigate('/auth')); }}><LogOut size={17}/>Sign out</button></div>
    </aside>
    <main className="broker-main">
      <header className="broker-topbar"><div className="breadcrumbs"><span>Workspace</span><span className="crumb-divider">/</span><b>Overview</b></div><div className="topbar-actions"><span className="market-open"><i/>Feed <b>{tradingStatus?.ready ? 'Ready' : 'Waiting'}</b></span><span className="topbar-avatar">P</span></div></header>
      <div className="dashboard-content">
        <section className="welcome-row"><div><div className="eyebrow">{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }).toUpperCase()} <span className="eyebrow-line"/> YOUR ACCOUNT AT A GLANCE</div><h1>Your trading workspace<span className="heading-period">.</span></h1><p>Here’s what’s happening in your trading workspace.</p></div><div className="welcome-actions"><button className="button button-secondary" onClick={() => void createDemo()} disabled={creatingDemo}><Zap size={15}/>{creatingDemo ? 'Preparing demo…' : 'Start guided demo'}</button><Link className="button button-secondary" to="/paper-portfolio"><WalletCards size={16}/>Portfolio</Link><Link className="button button-primary" to="/create-workflow"><Plus size={17}/>New automation</Link></div></section>
        <section className="account-banner"><div className="account-intro"><span className="account-icon"><WalletCards size={19}/></span><div><div className="account-name">Paper account <span className="account-chip">SIMULATED</span></div><div className="account-description">Practice with live market references, without real orders.</div></div></div><div className="account-status"><span className={`status-dot ${tradingStatus?.ready ? 'is-ready' : ''}`}/>{tradingStatus?.ready ? 'Market data connected' : tradingStatus ? 'Waiting for market data' : 'Connecting to market data'}</div></section>
        <section className="metrics-grid">
          <article className="metric-card balance-card"><div className="metric-heading">TOTAL ACCOUNT VALUE <span className="metric-symbol">USD</span></div><div className="metric-value">{portfolioError ? 'Unavailable' : portfolio ? dollars(portfolio.account.totalEquity) : '—'}</div><div className="metric-foot"><span className="metric-note">Cash + open positions</span><Link to="/paper-portfolio" className="subtle-link">Account details <ArrowRight size={13}/></Link></div></article>
          <article className="metric-card"><div className="metric-heading">AVAILABLE TO TRADE <span className="metric-mini-icon"><Command size={15}/></span></div><div className="metric-value">{portfolio ? dollars(portfolio.account.availableBuyingPower) : '—'}</div><div className="metric-foot"><span className="metric-note">Buying power</span><span className="metric-detail">{portfolio ? `${dollars(portfolio.account.reservedBuyingPower)} reserved` : 'Loading account'}</span></div></article>
          <article className="metric-card"><div className="metric-heading">UNREALIZED RETURN <span className="metric-mini-icon"><Activity size={15}/></span></div><div className={`metric-value ${portfolio?.account.unrealizedPnl && Number(portfolio.account.unrealizedPnl) >= 0 ? 'positive-value' : ''}`}>{portfolio ? dollars(portfolio.account.unrealizedPnl) : '—'}</div><div className="metric-foot"><span className="metric-note">Open positions</span><span className="return-note"><ArrowUpRight size={13}/>{portfolio?.account.marksFresh ? 'Live estimate' : 'Awaiting fresh quotes'}</span></div></article>
          <article className="metric-card"><div className="metric-heading">AUTOMATIONS <span className="metric-mini-icon"><Zap size={15}/></span></div><div className="metric-value">{loading ? '—' : <>{activeCount}<span className="metric-denom"> / {workflows.length}</span></>}</div><div className="metric-foot"><span className="metric-note">Currently active</span><Link to="/create-workflow" className="subtle-link">Build a workflow <ArrowRight size={13}/></Link></div></article>
        </section>
        {tradingStatus?.killSwitch && <div role="status" className="kill-alert">Emergency stop is active. New trades are paused.</div>}
        <section className="content-grid">
          <div className="panel workflows-panel"><div className="panel-header"><div><div className="panel-kicker">YOUR STRATEGIES</div><h2>Automations <span className="panel-count">{workflows.length}</span></h2></div><Link to="/create-workflow" className="text-action">Create automation <Plus size={15}/></Link></div>
            {demoError && <div role="alert" className="empty-workflows"><p>{demoError}</p><button className="button button-secondary" disabled={creatingDemo} onClick={() => void createDemo(true)}>Retry demo setup</button></div>}
            {error ? <div className="empty-workflows"><div className="empty-symbol"><CircleHelp size={21}/></div><h3>We couldn’t load your automations</h3><p>{error}</p><button className="button button-secondary" onClick={() => window.location.reload()}>Try again</button></div> : loading ? <div className="loading-state"><span className="loading-pulse"/>Loading your automations…</div> : workflows.length === 0 ? <div className="empty-workflows"><div className="empty-symbol"><Boxes size={21}/></div><h3>Your next idea starts here</h3><p>Build an automation visually, then test it with simulated orders in your paper account.</p><div className="empty-actions"><Link className="button button-primary" to="/create-workflow"><Plus size={16}/>Create automation</Link><button className="button button-secondary" onClick={() => void createDemo()} disabled={creatingDemo}><Zap size={15}/>{creatingDemo ? 'Preparing guided demo…' : 'Start guided demo'}</button></div></div> : <div className="workflow-list">{workflows.map((workflow) => <Link key={workflow._id} to={`/workflow/${workflow._id}`} className="workflow-row"><span className="workflow-icon"><WorkflowIcon size={18}/></span><span className="workflow-main"><b>{workflow.name || 'Untitled workflow'}</b><small><span>{workflow.nodes.length} steps</span><span className="list-separator">·</span><Clock3 size={12}/> Workflow</small></span><span className={`workflow-state ${workflow.enabled ? 'running' : ''}`}><i/>{workflow.enabled ? 'Running' : 'Paused'}</span><ArrowRight className="workflow-arrow" size={16}/></Link>)}</div>}
            <div className="panel-footer"><span><span className="footer-live-dot"/>Save and publish edits in the builder</span><Link to="/create-workflow">Open workflow builder <ArrowRight size={13}/></Link></div>
          </div>
          <aside className="right-rail"><div className="panel quick-panel"><div className="panel-header compact"><div><div className="panel-kicker">QUICK ACCESS</div><h2>Shortcuts</h2></div></div><Link to="/create-workflow" className="shortcut-row"><span className="shortcut-icon purple"><Plus size={17}/></span><span><b>New automation</b><small>Start with a blank canvas</small></span><ArrowRight size={15}/></Link><Link to="/paper-portfolio" className="shortcut-row"><span className="shortcut-icon green"><BarChart3 size={17}/></span><span><b>View portfolio</b><small>Positions and activity</small></span><ArrowRight size={15}/></Link></div>
            <div className="safety-card"><div className="safety-icon"><ShieldCheck size={18}/></div><div className="safety-title">Built for practice</div><p>Your workflows run in simulation. Every fill uses estimated market prices, and no broker orders are placed.</p><Link to="/paper-portfolio">How paper trading works <ArrowRight size={13}/></Link><div className="safety-watermark"><ShieldCheck size={86}/></div></div>
            <div className="market-note"><span className="market-note-icon"><Activity size={15}/></span><p><b>Market data</b><br/>Kraken spot reference prices update as quotes arrive.</p><Link aria-label="View market data" to="/paper-portfolio"><ArrowRight size={15}/></Link></div>
          </aside>
        </section>
        {portfolio?.account.marksFresh === false && <p className="stale-note"><ArrowDownRight size={14}/>Current P/L is unavailable until held assets have fresh quotes.</p>}
        <footer className="dashboard-footer"><span>Node Trading · Paper environment</span><span>Market data by Kraken <span className="footer-separator">·</span> <Link to="/paper-portfolio">Account activity</Link></span></footer>
      </div>
    </main>
  </div>;
}
