import './WorkflowWorkspace.css';
import { ArrowLeft, ArrowUpRight, Check, CircleAlert, GitBranch, History, MoreHorizontal, Pause, Play, Plus, Save, ShieldCheck, SlidersHorizontal, Trash2, Copy } from 'lucide-react';
import { useEffect, useState, useCallback, useMemo } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  ReactFlow,
  addEdge,
  Background,
  Controls,
  applyNodeChanges,
  applyEdgeChanges,
  type Edge,
  type NodeChange,
  type EdgeChange,
} from '@xyflow/react';
import { apiCancelExecution, apiDeleteWorkflow, apiDuplicateWorkflow, apiExecuteWorkflow, apiGetWorkflow, apiListExecutions, apiUpdateWorkflow, apiPublishWorkflow, apiSetWorkflowEnabled, apiError, type Workflow, type WorkflowExecution } from '@/lib/http';
import { TriggerSheet } from '@/component/TriggerSheet';
import { ActionSheet } from '@/component/ActionSheet';
import { Timer } from '@/nodes/triggers/Timer';
import { PriceTrigger } from '@/nodes/triggers/PriceTrigger';
import { Lighter } from '@/nodes/actions/Lighter';
import type { NodeKind, NodeMetadata } from '@/component/CreateWorkflow';
import { validateWorkflowGraph } from 'common/types';
import { SUPPORTED_ASSETS } from 'common/types';
import { editorNodeToWorkflowNode, workflowNodeToEditorNode, type EditorWorkflowNode } from '@/lib/workflow-dto';
import { MarketChartPanel } from '@/component/MarketChartPanel';
import type { ChartPriceLine } from '@/component/CandleChart';

const nodeTypes = {
  timer: Timer,
  'price-trigger': PriceTrigger,
  lighter: Lighter,
};


export default function WorkflowDetail() {
  const { workflowId } = useParams<{ workflowId: string }>();
  const navigate = useNavigate();
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [nodes, setNodes] = useState<EditorWorkflowNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [recentExecutions, setRecentExecutions] = useState<WorkflowExecution[]>([]);
  const [cancellingExecutionId, setCancellingExecutionId] = useState<string | null>(null);
  const [runMessage, setRunMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showTriggerSheet, setShowTriggerSheet] = useState(false);
  const [showActionSheet, setShowActionSheet] = useState(false);
  const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
  const [connectionSource, setConnectionSource] = useState<string | null>(null);
  const [actionPosition, setActionPosition] = useState<{ x: number; y: number } | null>(null);
  const [savedName, setSavedName] = useState('');
  const [savedGraph, setSavedGraph] = useState('');
  const [selectedAsset, setSelectedAsset] = useState<string>('BTC');
  const canEdit = workflow?.role !== 'viewer';
  const isOwner = workflow?.role === 'owner';
  const graphJson = JSON.stringify({ nodes: nodes.map(editorNodeToWorkflowNode), edges: edges.map(({ id, source, target }) => ({ id, source, target })) });
  const dirty = !!workflow && (workflow.name !== savedName || graphJson !== savedGraph);

  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  useEffect(() => {
    if (!workflowId) return;
    let active = true;
    apiGetWorkflow(workflowId).then((wf) => {
      if (!active) return;
      setLoadError(null);
      setWorkflow(wf);
      setSavedName(wf.name);
      const editorNodes = wf.nodes.map(workflowNodeToEditorNode);
      setNodes(editorNodes);
      const initialAsset = editorNodes.find((node) => node.data.kind === 'trigger' && node.type === 'price-trigger')?.data.metadata as { asset?: string } | undefined
        ?? editorNodes.find((node) => node.data.kind === 'action')?.data.metadata as { symbol?: string } | undefined;
      if (initialAsset && 'asset' in initialAsset && initialAsset.asset && SUPPORTED_ASSETS.includes(initialAsset.asset as typeof SUPPORTED_ASSETS[number])) setSelectedAsset(initialAsset.asset);
      else if (initialAsset && 'symbol' in initialAsset && initialAsset.symbol && SUPPORTED_ASSETS.includes(initialAsset.symbol as typeof SUPPORTED_ASSETS[number])) setSelectedAsset(initialAsset.symbol);
      setEdges(wf.edges);
      setSavedGraph(JSON.stringify({ nodes: editorNodes.map(editorNodeToWorkflowNode), edges: wf.edges.map(({ id, source, target }) => ({ id, source, target })) }));
      if (wf.nodes.length === 0) setShowTriggerSheet(true);
    }).catch(() => { if (active) setLoadError('Could not load this workflow. Please try again.'); });
    return () => { active = false; };
  }, [workflowId]);

  const refreshExecutions = useCallback(async () => {
    if (!workflowId) return;
    const page = await apiListExecutions(workflowId, 1, 5);
    setRecentExecutions(page.items);
  }, [workflowId]);

  useEffect(() => {
    void refreshExecutions().catch(() => undefined);
    const refreshStatus = async () => {
      if (!workflowId) return;
      try {
        const latest = await apiGetWorkflow(workflowId);
        setWorkflow((current) => current && (current.enabled !== latest.enabled || current.revision !== latest.revision || current.state !== latest.state)
          ? { ...current, enabled: latest.enabled, revision: latest.revision, state: latest.state, published: latest.published }
          : current);
      } catch { /* keep the current editor state while temporarily offline */ }
    };
    const timer = window.setInterval(() => { void refreshExecutions().catch(() => undefined); void refreshStatus(); }, 5000);
    return () => window.clearInterval(timer);
  }, [refreshExecutions]);

  function openActionSheet(source: string | null = null, position: { x: number; y: number } | null = null) {
    if (!canEdit) return;
    setConnectionSource(source);
    setActionPosition(position);
    setShowActionSheet(true);
  }

  function addTrigger(type: NodeKind, metadata: NodeMetadata) {
    const node: EditorWorkflowNode = {
      id: crypto.randomUUID(), nodeId: type, type, position: { x: 120, y: 220 },
      data: { kind: 'trigger', metadata },
    };
    if (editingNodeId) {
      setNodes((current) => current.map((existing) => existing.id === editingNodeId ? { ...existing, type, nodeId: type, data: { kind: 'trigger', metadata } } : existing));
      setEditingNodeId(null);
    } else {
      setNodes((current) => {
        const existingTrigger = current.find((existing) => existing.data.kind === 'trigger');
        if (!existingTrigger) return [...current, node];
        return current.map((existing) => existing.id === existingTrigger.id
          ? { ...existing, type, nodeId: type, data: { kind: 'trigger', metadata } }
          : existing);
      });
    }
    setShowTriggerSheet(false);
  }

  function addAction(type: NodeKind, metadata: NodeMetadata, credentialId?: string) {
    if (editingNodeId) {
      setNodes((current) => current.map((existing) => existing.id === editingNodeId ? { ...existing, type, nodeId: type, credentialId, data: { kind: 'action', metadata } } : existing));
      setEditingNodeId(null);
      setShowActionSheet(false);
      return;
    }
    const nodeId = crypto.randomUUID();
    const position = actionPosition ?? { x: 360 + nodes.length * 40, y: 220 + nodes.length * 30 };
    setNodes((current) => [...current, { id: nodeId, nodeId: type, type, position, data: { kind: 'action', metadata }, credentialId }]);
    const source = connectionSource ?? nodes.at(-1)?.id;
    if (source) {
      setEdges((current) => [...current, { id: `${source}-${nodeId}`, source, target: nodeId }]);
    }
    setConnectionSource(null);
    setActionPosition(null);
    setShowActionSheet(false);
  }

  function changeChartAsset(asset: string) {
    if (!SUPPORTED_ASSETS.includes(asset as typeof SUPPORTED_ASSETS[number])) return;
    setSelectedAsset(asset);
    setNodes((current) => current.map((node) => {
      if (node.data.kind === 'action') return { ...node, data: { ...node.data, metadata: { ...(node.data.metadata as object), symbol: asset } } };
      if (node.type === 'price-trigger') return { ...node, data: { ...node.data, metadata: { ...(node.data.metadata as object), asset } } };
      return node;
    }));
  }

  const chartLines = useMemo<ChartPriceLine[]>(() => {
    const draft = nodes.find((node) => node.type === 'price-trigger');
    const draftMetadata = draft?.data.metadata as { asset?: string; price?: number; direction?: 'ABOVE' | 'BELOW' } | undefined;
    const published = workflow?.published?.nodes?.find((node) => node.type === 'price-trigger');
    const publishedMetadata = published?.data.metadata as { asset?: string; price?: number; direction?: 'ABOVE' | 'BELOW' } | undefined;
    const result: ChartPriceLine[] = [];
    if (publishedMetadata?.asset === selectedAsset && publishedMetadata.price) result.push({ id: 'published-trigger', price: publishedMetadata.price, color: '#64748b', title: workflow?.enabled ? 'Published trigger' : 'Saved published trigger' });
    if (draftMetadata?.asset === selectedAsset && draftMetadata.price) {
      const same = publishedMetadata?.asset === draftMetadata.asset && publishedMetadata.price === draftMetadata.price;
      if (same && result.length) result[0] = { ...result[0], title: 'Published + draft trigger' };
      else result.push({ id: 'draft-trigger', price: draftMetadata.price, color: '#7c3aed', title: `Draft cross ${draftMetadata.direction ?? 'ABOVE'}`, dashed: dirty });
    }
    return result;
  }, [nodes, workflow, selectedAsset, dirty]);

  function placeChartTrigger(price: number, currentPrice: number) {
    const existing = nodes.find((node) => node.data.kind === 'trigger');
    const metadata = { asset: selectedAsset, price: Number(price.toPrecision(10)), direction: price >= currentPrice ? 'ABOVE' : 'BELOW', decimals: 8 } as NodeMetadata;
    if (existing) {
      setNodes((current) => current.map((node) => node.id === existing.id ? { ...node, type: 'price-trigger', nodeId: 'price-trigger', data: { kind: 'trigger', metadata } } : node));
    } else {
      setNodes((current) => [{ id: crypto.randomUUID(), nodeId: 'price-trigger', type: 'price-trigger', position: { x: 120, y: 100 }, data: { kind: 'trigger', metadata } }, ...current]);
    }
    setRunMessage(`Draft price trigger placed at $${price.toLocaleString(undefined, { maximumFractionDigits: 2 })} crossing ${price >= currentPrice ? 'above' : 'below'}. Save and publish to activate it.`);
  }

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      setNodes((nds) => applyNodeChanges(changes, nds) as EditorWorkflowNode[]);
      const removed = new Set(changes.filter((change) => change.type === 'remove').map((change) => change.id));
      if (removed.size > 0) setEdges((current) => current.filter((edge) => !removed.has(edge.source) && !removed.has(edge.target)));
    },
    []
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => setEdges((eds) => applyEdgeChanges(changes, eds)),
    []
  );

  async function handleSave() {
    if (!workflowId || !workflow) return;
    setSaving(true);
    setSaveError(null);
    if (!workflow.name.trim()) {
      setSaveError('Workflow name cannot be blank.');
      setSaving(false);
      return;
    }
    try {
      const payload = {
        name: workflow.name,
        enabled: workflow.enabled,
        nodes: nodes.map(editorNodeToWorkflowNode),
        edges: edges.map(({ id, source, target }) => ({ id, source, target })),
      };
      const validation = validateWorkflowGraph(payload);
      if (!validation.success) {
        setSaveError(validation.message);
        return;
      }
      const result = await apiUpdateWorkflow(workflowId, { ...payload, revision: workflow.revision });
      setWorkflow({ ...workflow, ...payload, ...result });
      setSavedName(payload.name);
      setSavedGraph(JSON.stringify({ nodes: payload.nodes, edges: payload.edges }));
      setRunMessage('Draft saved. Publish when ready to run this version.');
    } catch (error) {
      setSaveError(apiError(error, 'Could not save workflow. Check the graph and try again.'));
    } finally {
      setSaving(false);
    }
  }

  async function handleRun() {
    if (!workflowId || !workflow) return;
    if (dirty || workflow.state !== 'published') { setRunMessage('Save and publish your changes before running.'); return; }
    const payload = {
      nodes: nodes.map(editorNodeToWorkflowNode),
      edges: edges.map(({ id, source, target }) => ({ id, source, target })),
    };
    const validation = validateWorkflowGraph(payload);
    if (!validation.success) {
      setRunMessage(validation.message);
      return;
    }
    setRunning(true);
    setRunMessage(null);
    try {
      const result = await apiExecuteWorkflow(workflowId);
      setRunMessage(`${result.message}. Execution ${result.id} is being tracked below.`);
      await refreshExecutions().catch(() => undefined);
    } catch (error) {
      setRunMessage(apiError(error, 'Could not queue workflow'));
    } finally {
      setRunning(false);
    }
  }

  async function cancelExecution(execution: WorkflowExecution) {
    const id = execution._id ?? execution.id;
    if (!id || !window.confirm('Stop the remaining actions in this paper execution? A committed fill cannot be reversed.')) return;
    setCancellingExecutionId(id);
    try {
      await apiCancelExecution(id);
      setRunMessage('Cancellation requested. The status below will update as the executor stops.');
      await refreshExecutions().catch(() => undefined);
    } catch (error) {
      setRunMessage(apiError(error, 'Could not cancel this execution. It may already be complete.'));
    } finally {
      setCancellingExecutionId(null);
    }
  }

  function deleteSelectedNodes() {
    const selected = new Set(nodes.filter((node) => node.selected).map((node) => node.id));
    if (selected.size === 0) return;
    if (!window.confirm('Delete the selected nodes and their connections?')) return;
    setNodes((current) => current.filter((node) => !selected.has(node.id)));
    setEdges((current) => current.filter((edge) => !selected.has(edge.source) && !selected.has(edge.target)));
  }

  function editNode(nodeId: string) {
    if (!canEdit) return;
    const node = nodes.find((candidate) => candidate.id === nodeId);
    if (!node) return;
    setEditingNodeId(nodeId);
    if (node.data.kind === 'action') setShowActionSheet(true);
    else setShowTriggerSheet(true);
  }

  if (loadError) return <div className="p-6 text-red-600"><p>{loadError}</p><button className="underline" onClick={() => window.location.reload()}>Retry</button> · <Link className="underline" to="/dashboard">Back to dashboard</Link></div>;
  if (!workflow) return <p className="p-6 text-muted-foreground">Loading workflow...</p>;

  return (
    <div className="workflow-workspace">
      {showTriggerSheet && <TriggerSheet onClose={() => { setShowTriggerSheet(false); setEditingNodeId(null); }} initialKind={nodes.find((node) => node.id === editingNodeId)?.type as NodeKind | undefined} initialMetadata={nodes.find((node) => node.id === editingNodeId)?.data.metadata as Partial<import('common/types').PriceTriggerMetadata & import('common/types').TimerNodeMetadata> | undefined} selectedAsset={selectedAsset} onSelect={addTrigger} />}
      {showActionSheet && <ActionSheet onClose={() => { setShowActionSheet(false); setEditingNodeId(null); }} initialMetadata={nodes.find((node) => node.id === editingNodeId)?.data.metadata as Partial<import('common/types').TradingMetadata & import('common/types').PriceTriggerMetadata & import('common/types').TimerNodeMetadata> | undefined} selectedAsset={selectedAsset as import('common/types').TradingMetadata['symbol']} onSelect={addAction} />}
      <header className="workspace-header">
        <div className="workspace-identity">
          <Link to="/dashboard" aria-label="Back to dashboard" className="workspace-back"><ArrowLeft size={17}/></Link><div className="workspace-title"><div className="workspace-breadcrumb">Workspace <span>/</span> Automations <span>/</span> <b>Editor</b></div>
        <input
          aria-label="Workflow name"
          disabled={!canEdit}
          className="workspace-name"
          value={workflow.name}
          onChange={(event) => setWorkflow({ ...workflow, name: event.target.value })}
          placeholder="Untitled workflow"
        /></div><span className="workspace-paper"><ShieldCheck size={12}/>Paper</span>
        </div>
        <div className="workspace-header-actions">
          <button
            onClick={async () => {
              if (!workflowId) return;
              const enabled = !workflow.enabled;
              try {
                const result = await apiSetWorkflowEnabled(workflowId, workflow.revision, enabled);
                setWorkflow({ ...workflow, ...result, enabled });
              } catch (error) {
                setSaveError(apiError(error, 'Could not change workflow status. Please try again.'));
              }
            }}
            className={`rounded-lg border px-3 py-2 text-sm font-medium ${workflow.enabled ? 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100' : 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'}`}
            disabled={!isOwner || saving}
          >
            {workflow.enabled ? <><Pause size={14}/>Pause</> : <><Play size={14}/>Enable</>}
          </button>
          <button onClick={handleRun} disabled={running || !isOwner || !workflow.enabled || dirty || workflow.state !== 'published'} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-40">
            <Play size={14}/>{running ? 'Queueing…' : 'Run once'}
          </button>
          <Link
            to={`/workflow/${workflowId}/executions`}
            onClick={(event) => { if (dirty && !window.confirm('Leave with unsaved changes?')) event.preventDefault(); }}
            className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"
          >
            <History size={15}/>Activity
          </Link>
          <details className="workspace-more"><summary aria-label="More workflow actions"><MoreHorizontal size={18}/></summary><div className="workspace-menu">          <button disabled={!isOwner} onClick={async () => { if (!workflowId || !window.confirm('Duplicate this workflow?')) return; try { const duplicate = await apiDuplicateWorkflow(workflowId); navigate(`/workflow/${duplicate.id}`); } catch (error) { setSaveError(apiError(error, 'Could not duplicate workflow.')); } }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-40">
            <Copy size={14}/>Duplicate workflow
          </button>
          <button disabled={!isOwner} onClick={async () => { if (!workflowId || !window.confirm('Delete this workflow? Its execution and audit records will be retained.')) return; try { await apiDeleteWorkflow(workflowId); navigate('/dashboard'); } catch (error) { setSaveError(apiError(error, 'Could not delete workflow.')); } }} className="rounded-lg border border-red-100 bg-white px-3 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-40">
            <Trash2 size={14}/>Delete workflow
          </button>
</div></details>
          <button
            onClick={handleSave}
            disabled={saving || !canEdit || !dirty}
            className="rounded-lg bg-teal-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-teal-700 disabled:opacity-40"
          >
            {!dirty && !saving ? <Check size={14}/> : <Save size={14}/>} {saving ? 'Saving…' : dirty ? 'Save draft' : 'Saved'}
          </button>
        </div>
      </header>
      <div className="workspace-statebar">
        <span className="workspace-state-label"><GitBranch size={13}/>Workflow</span><span className={`rounded-full px-2.5 py-1 font-semibold ${workflow.enabled ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>{workflow.enabled ? 'Running' : 'Paused'}</span><span className="text-slate-500">Saved r{workflow.revision}{workflow.published ? ` · Published r${workflow.published.revision}` : ' · Never published'}</span>{dirty && <span className="rounded-full bg-amber-100 px-2.5 py-1 font-semibold text-amber-900">Unsaved changes</span>}
        {isOwner && workflow.state !== 'published' && <>
          <button className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-1.5 font-semibold text-teal-900 hover:bg-teal-100 disabled:opacity-40" disabled={dirty || saving} onClick={async () => { if (!workflowId) return; setSaving(true); try { const result = await apiPublishWorkflow(workflowId, workflow.revision); setWorkflow({ ...workflow, ...result }); setSaveError(null); } catch (error) { setSaveError(apiError(error, 'Could not publish workflow.')); } finally { setSaving(false); } }}>Publish changes <ArrowUpRight size={13}/></button>
        </>}
      </div>
      {runMessage && <p role="status" className="workspace-notice"><Check size={14}/><span>{runMessage}</span><button type="button" aria-label="Dismiss message" onClick={() => setRunMessage(null)}>×</button></p>}
      {saveError && <p role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-red-200 bg-red-50 px-5 py-2 text-sm text-red-800">{saveError} <button className="font-medium underline" onClick={() => { if (window.confirm('Discard local changes and reload?')) window.location.reload(); }}>Reload saved workflow</button></p>}
      <section aria-label="Paper execution activity" className="workspace-activity">
        <span className="activity-label"><History size={14}/>Recent activity</span>{recentExecutions.some((execution) => execution.status === 'failure') && <Link className="activity-failure" to={`/workflow/${workflowId}/executions`}><CircleAlert size={13}/>{recentExecutions.filter((execution) => execution.status === 'failure').length} failed · review details<ArrowUpRight size={12}/></Link>}
        {recentExecutions.length === 0 && <span className="text-slate-500">No executions yet</span>}
        {recentExecutions.filter((execution) => execution.status !== 'failure').slice(0, 3).map((execution) => {
          const id = execution._id ?? execution.id;
          const fill = execution.results?.find((result) => result.status === 'success' && result.result && typeof result.result === 'object')?.result as { mode?: string; fillPrice?: string; asset?: string; side?: string } | undefined;
          const cancellable = execution.status === 'pending' || (execution.status === 'running' && !execution.cancelRequestedAt);
          return <span key={id} className="execution-chip" title={execution.error ?? execution.status}>
            <span className={`font-semibold ${execution.status === 'success' ? 'text-emerald-700' : execution.status === 'failure' ? 'text-red-700' : 'text-slate-700'}`}>{execution.status === 'success' && fill?.mode === 'paper' ? 'Filled' : execution.status ?? 'Unknown'}</span>
            {fill?.mode === 'paper' && <span>{fill.side?.toUpperCase()} {fill.asset} at ${fill.fillPrice}</span>}
            {execution.cancelRequestedAt && <span>cancel requested</span>}
            {isOwner && cancellable && id && <button type="button" className="underline disabled:opacity-50" disabled={cancellingExecutionId === id} onClick={() => void cancelExecution(execution)}>{cancellingExecutionId === id ? 'Canceling…' : 'Cancel'}</button>}
          </span>;
        })}
        <Link className="activity-link" to={`/workflow/${workflowId}/executions`}>View executions <ArrowUpRight size={12}/></Link>
      </section>
      {new URLSearchParams(window.location.search).get('guidedDemo') === '1' && <section className="border-b border-teal-200 bg-teal-50 px-5 py-4 text-sm text-teal-950" aria-label="Guided demo notes">
        <h2 className="font-semibold">Presenter guide · BTC accumulation</h2>
        <p className="mt-1">This paused paper strategy buys 0.0001 BTC every 10 seconds, for up to six successful runs. It uses fresh Kraken spot quotes with simulated fees and slippage; no broker orders are sent.</p>
        <p className="mt-1"><b>Walkthrough:</b> Explain the timer and buy action on the canvas, then point out the chart and execution activity. Select <b>Enable</b> when ready to start. Select <b>Pause</b> to stop future entries; committed fills remain in the paper account. Use the portfolio page to review positions and activity.</p>
      </section>}
      {workflow.published?.nodes?.some((node) => node.type === 'price-trigger' && (node.data.metadata as { asset?: string }).asset !== selectedAsset) && workflow.enabled && <p className="border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-950">Published version is monitoring {(workflow.published.nodes.find((node) => node.type === 'price-trigger')?.data.metadata as { asset?: string }).asset}. Save and publish chart edits to switch markets.</p>}
      <div className="workspace-panels">
        <MarketChartPanel workflowId={workflowId ?? ''} asset={selectedAsset} onAssetChange={changeChartAsset} lines={chartLines} canEdit={canEdit} canTrade={isOwner} onPlaceTrigger={placeChartTrigger} />
        <section className="workflow-canvas" aria-label="Workflow graph">
        <div className="canvas-toolbar"><div className="canvas-heading"><span className="canvas-icon"><GitBranch size={17}/></span><div><h2>Strategy builder</h2><p>{nodes.length} nodes · {edges.length} connections</p></div></div><div className="canvas-edit-actions">          <button
            onClick={() => openActionSheet()}
            disabled={!canEdit}
            className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50"
          >
            <Plus size={14}/>Add trade
          </button>
          {canEdit && <button onClick={() => {
            const trigger = nodes.find((node) => node.data.kind === 'trigger');
            if (trigger) editNode(trigger.id);
            else { setEditingNodeId(null); setShowTriggerSheet(true); }
          }} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-medium hover:bg-slate-50"><SlidersHorizontal size={14}/>{nodes.some((node) => node.data.kind === 'trigger') ? 'Trigger settings' : 'Add trigger'}</button>}
          <button onClick={deleteSelectedNodes} disabled={!canEdit || !nodes.some((node) => node.selected)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 disabled:opacity-40">
            <Trash2 size={14}/><span>Remove selected</span>
          </button>
</div></div>
        <div className="canvas-flow">
        <ReactFlow
          nodeTypes={nodeTypes}
          nodesDraggable={canEdit}
          nodesConnectable={canEdit}
          deleteKeyCode={null}
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={(connection) => setEdges((current) => addEdge(connection, current))}
          onConnectEnd={(_event, connectionState) => {
            if (!connectionState.isValid && connectionState.fromNode) {
              openActionSheet(connectionState.fromNode.id, connectionState.to ?? { x: 0, y: 0 });
            }
          }}
          onNodeDoubleClick={(_event, node) => editNode(node.id)}
          fitView
          fitViewOptions={{ padding: 0.25, maxZoom: 1 }}
          defaultEdgeOptions={{ type: 'smoothstep', style: { stroke: '#a2b6ad', strokeWidth: 1.5 } }}
        >
          <Background gap={24} size={1} color="#d4dfd9" />
          <Controls />
        </ReactFlow></div>
        <div className="canvas-footer"><span><span className="canvas-footer-dot"/>Draft canvas</span><span>Double-click a node to configure · Drag to arrange</span></div>
        </section>
      </div>
    </div>
  );
}
