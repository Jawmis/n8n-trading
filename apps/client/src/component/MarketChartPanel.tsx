import { CandlestickChart, ListOrdered, Plus, Wallet } from 'lucide-react';
import { subscribePaperStream } from '@/lib/paper-stream';
import { apiPauseAsset } from '@/lib/http';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SUPPORTED_ASSETS } from 'common/types';
import { apiCancelPaperLimitOrder, apiClosePaperPosition, apiDeletePaperPositionStop, apiError, apiGetMarketCandles, apiGetPaperPortfolio, apiListPaperLimitOrders, apiListPaperPositionStops, apiListWorkflowPaperFills, apiPlacePaperLimitOrder, apiSetPaperPositionStop, type MarketCandles, type MarketInterval, type PaperLimitOrder, type PaperPortfolio, type PaperPositionStop, type WorkflowPaperFill } from '@/lib/http';
import { CandleChart, type ChartPriceLine } from '@/component/CandleChart';

const intervals: Array<{ value: MarketInterval; label: string }> = [
  { value: 1, label: '1m' }, { value: 5, label: '5m' }, { value: 15, label: '15m' },
  { value: 30, label: '30m' }, { value: 60, label: '1h' }, { value: 240, label: '4h' },
  { value: 1440, label: '1d' }, { value: 10080, label: '1w' },
];

export function MarketChartPanel({ workflowId, asset, onAssetChange, lines, canEdit, canTrade, onPlaceTrigger }: {
  workflowId: string; asset: string; onAssetChange: (asset: string) => void;
  lines: ChartPriceLine[]; canEdit: boolean; canTrade: boolean; onPlaceTrigger: (price: number, currentPrice: number) => void;
}) {
  const [dock, setDock] = useState<'positions' | 'orders' | 'ticket'>('positions');
  const [interval, setInterval] = useState<MarketInterval>(15);
  const [data, setData] = useState<MarketCandles | null>(null);
  const [fills, setFills] = useState<WorkflowPaperFill[]>([]);
  const [portfolio, setPortfolio] = useState<PaperPortfolio | null>(null);
  const [orders, setOrders] = useState<PaperLimitOrder[]>([]);
  const [stops, setStops] = useState<PaperPositionStop[]>([]);
  const [pendingStop, setPendingStop] = useState<{ side: 'long' | 'short'; price: number } | null>(null);
  const [orderSide, setOrderSide] = useState<'long' | 'short'>('long');
  const [orderQuantity, setOrderQuantity] = useState('');
  const [limitPrice, setLimitPrice] = useState('');
  const [reduceOnly, setReduceOnly] = useState(false);
  const [orderPending, setOrderPending] = useState(false);
  const [orderMessage, setOrderMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [clock, setClock] = useState(Date.now());
  const [placing, setPlacing] = useState(false);

  const queryKey = `${workflowId}:${asset}:${interval}`;
  const currentQuery = useRef(queryKey);
  currentQuery.current = queryKey;
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++requestId.current;
    const results = await Promise.allSettled([
      apiGetMarketCandles(asset, interval),
      apiListWorkflowPaperFills(workflowId, asset),
      apiGetPaperPortfolio(),
      apiListPaperLimitOrders(workflowId),
      apiListPaperPositionStops(workflowId, asset),
    ]);
    if (currentQuery.current !== queryKey || id !== requestId.current) return;
    const candleResult = results[0];
    if (candleResult.status === 'fulfilled') { setData(candleResult.value); setError(candleResult.value.lastError); }
    else setError('Market data could not be refreshed. Showing the last candles received.');
    if (results[1].status === 'fulfilled') setFills(results[1].value);
    if (results[2].status === 'fulfilled') setPortfolio(results[2].value);
    if (results[3].status === 'fulfilled') setOrders(results[3].value);
    if (results[4].status === 'fulfilled') setStops(results[4].value);
  }, [asset, interval, workflowId, queryKey]);

  useEffect(() => {
    let active = true;
    const poll = async () => { if (active) await refresh(); };
    void poll();
    const timer = window.setInterval(poll, 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [refresh]);

  useEffect(() => { setData(null); setPlacing(false); }, [interval]);
  useEffect(() => {
    let alive = true;
    let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshSoon = () => { if (snapshotTimer) return; snapshotTimer = setTimeout(() => { snapshotTimer = undefined; if (alive) void refresh(); }, 100); };
    const unsubscribe = subscribePaperStream((kind, payload) => {
      if (kind === 'connection') setConnected(payload.connected);
      if (kind === 'snapshot' || kind === 'change') refreshSoon();
      if (kind === 'quotes') {
        const quote = payload.quotes.find((item: { asset: string }) => item.asset === asset);
        if (!quote) return;
        const time = new Date(quote.capturedAt).getTime();
        const fresh = Date.now() - time >= 0 && Date.now() - time < 10000;
        setData((current) => {
          if (!current || !fresh) return current;
          const price = Number(quote.last);
          const bucket = Math.floor(time / 1000 / (interval * 60)) * interval * 60;
          const candles = [...current.candles];
          const last = candles.at(-1);
          if (last && bucket === last.time) candles[candles.length - 1] = { ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) };
          else if (last && bucket > last.time) candles.push({ time: bucket, open: price, high: price, low: price, close: price, volume: 0, count: 0 });
          return { ...current, currentPrice: price, quoteCapturedAt: quote.capturedAt, quoteFresh: true, candles };
        });
      }
    });
    const clockTimer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => { alive = false; unsubscribe(); clearTimeout(snapshotTimer); clearInterval(clockTimer); };
  }, [asset, interval, refresh]);

  const quoteFresh = connected && !!data?.quoteFresh && !!data.quoteCapturedAt && clock - new Date(data.quoteCapturedAt).getTime() >= 0 && clock - new Date(data.quoteCapturedAt).getTime() < 10000;
  useEffect(() => { if (!data?.quoteFresh) setPlacing(false); }, [data?.quoteFresh]);
  useEffect(() => { setData(null); setFills([]); setOrders([]); setStops([]); setPendingStop(null); setPlacing(false); }, [asset, workflowId]);
  useEffect(() => { setOrderQuantity(''); setLimitPrice(''); setReduceOnly(false); setOrderMessage(null); }, [asset]);

  const positionLines: ChartPriceLine[] = useMemo(() => (portfolio?.positions ?? [])
    .filter((position) => position.asset === asset)
    .map((position) => ({ id: `position-${position.side}`, price: Number(position.averageEntryPrice), color: position.side === 'long' ? '#0f9f83' : '#e45c69', title: `Account ${position.side.toUpperCase()} entry · drag to set stop`, draggable: canTrade })), [portfolio?.positions, asset, canTrade]);
  const orderLines: ChartPriceLine[] = useMemo(() => orders.filter((order) => order.asset === asset && (order.status === 'open' || order.status === 'filling'))
    .map((order) => ({ id: `order-${order.id}`, price: Number(order.limitPrice), color: order.side === 'long' ? '#2563eb' : '#ea580c', title: `${order.status === 'filling' ? 'Filling' : 'Open'} ${order.side.toUpperCase()} limit`, dashed: order.status === 'open' })), [orders, asset]);
  const stopLines: ChartPriceLine[] = useMemo(() => stops.filter((stop) => stop.asset === asset && stop.status === 'active')
    .map((stop) => ({ id: `stop-${stop.side}`, price: Number(stop.stopPrice), color: '#dc2626', title: `${stop.side.toUpperCase()} stop`, dashed: true, draggable: canTrade })), [stops, asset, canTrade]);
  const previewLines: ChartPriceLine[] = useMemo(() => pendingStop ? [{ id: 'pending-stop-preview', price: pendingStop.price, color: '#f59e0b', title: `Confirm ${pendingStop.side.toUpperCase()} stop`, dashed: true }] : [], [pendingStop]);
  const chartLines = useMemo(() => [...lines, ...positionLines, ...orderLines, ...stopLines, ...previewLines], [lines, positionLines, orderLines, stopLines, previewLines]);
  const latest = data?.candles?.at(-1);
  const canPlace = canEdit && quoteFresh && data?.currentPrice !== null && (data?.candles.length ?? 0) > 0;

  async function submitLimitOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canTrade || !canPlace) return;
    setOrderPending(true);
    setOrderMessage(null);
    try {
      const order = await apiPlacePaperLimitOrder(workflowId, { asset, side: orderSide, quantity: orderQuantity, limitPrice, reduceOnly });
      setOrderMessage(`Paper limit order ${order.id} is open. It will fill only at a qualifying simulated price.`);
      setOrderQuantity('');
      await refresh();
    } catch (error) { setOrderMessage(apiError(error, 'Could not place paper limit order.')); }
    finally { setOrderPending(false); }
  }

  async function cancelLimitOrder(orderId: string) {
    setOrderPending(true);
    setOrderMessage(null);
    try {
      await apiCancelPaperLimitOrder(workflowId, orderId);
      setOrderMessage('Paper limit order cancelled; reserved buying power released.');
      await refresh();
    } catch (error) { setOrderMessage(apiError(error, 'Could not cancel paper limit order. It may already be filling.')); }
    finally { setOrderPending(false); }
  }

  async function closePosition(side: 'long' | 'short', quantity: string, closeAll: boolean) {
    if (!canTrade || !window.confirm(`${closeAll ? 'Close the full' : `Reduce the ${side}`} ${asset}/USD ${side} position using the next fresh paper quote?`)) return;
    setOrderPending(true);
    setOrderMessage(null);
    try {
      await apiClosePaperPosition(workflowId, { asset, side, quantity });
      setOrderMessage(`${side.toUpperCase()} ${asset}/USD ${closeAll ? 'position closed' : 'position reduced'} with a simulated paper fill.`);
      await refresh();
    } catch (error) { setOrderMessage(apiError(error, 'Could not close the paper position.')); }
    finally { setOrderPending(false); }
  }

  async function closeAllAssetPositions() {
    const positions = (portfolio?.positions ?? []).filter((position) => position.asset === asset);
    if (!canTrade || positions.length === 0 || !window.confirm(`Pause all ${asset} entry workflows, cancel entry orders, and close all long and short positions using fresh quotes?`)) return;
    setOrderPending(true);
    const failures: string[] = [];
    try {
      await apiPauseAsset(asset);
      for (const position of positions) {
        try { await apiClosePaperPosition(workflowId, { asset, side: position.side, quantity: position.quantity }); }
        catch (error) { failures.push(`${position.side}: ${apiError(error, 'close failed')}`); }
      }
      setOrderMessage(failures.length ? `Some positions closed; ${failures.join('; ')}` : `All ${asset}/USD paper positions closed.`);
      await refresh();
    } catch (error) { setOrderMessage(apiError(error, 'Could not pause entries; no positions were closed.')); } finally { setOrderPending(false); }
  }

  async function confirmStop() {
    if (!pendingStop) return;
    setOrderPending(true);
    try {
      await apiSetPaperPositionStop(workflowId, { asset, side: pendingStop.side, stopPrice: pendingStop.price.toFixed(6) });
      setOrderMessage(`${pendingStop.side.toUpperCase()} stop set at $${pendingStop.price.toFixed(2)} for the full remaining position.`);
      setPendingStop(null);
      await refresh();
    } catch (error) { setOrderMessage(apiError(error, 'Stop price was rejected. Check the quote and protective side.')); }
    finally { setOrderPending(false); }
  }

  async function removeStop(side: 'long' | 'short') {
    setOrderPending(true);
    try { await apiDeletePaperPositionStop(workflowId, { asset, side }); setOrderMessage(`${side.toUpperCase()} stop removed.`); await refresh(); }
    catch (error) { setOrderMessage(apiError(error, 'Could not remove position stop.')); }
    finally { setOrderPending(false); }
  }

  return <section className="market-workspace" aria-label="Market chart workspace">
    <div className="market-toolbar">
      <div className="market-selectors"><span className="market-panel-icon"><CandlestickChart size={19}/></span>
        <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">Market
          <select aria-label="Chart market" className="ml-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold normal-case tracking-normal text-slate-900 focus:border-teal-500 focus:outline-none" disabled={orderPending} value={asset} onChange={(event) => { setPlacing(false); onAssetChange(event.target.value); }}>
            {SUPPORTED_ASSETS.map((symbol) => <option key={symbol} value={symbol}>{symbol}/USD</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold uppercase tracking-wide text-slate-500">Interval
          <select aria-label="Candle interval" className="ml-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold normal-case tracking-normal text-slate-900 focus:border-teal-500 focus:outline-none" value={interval} onChange={(event) => setInterval(Number(event.target.value) as MarketInterval)}>
            {intervals.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-3 text-right">
        <div><span className="block text-lg font-semibold tabular-nums tracking-tight">{data?.currentPrice ? `$${data.currentPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : latest ? `$${latest.close.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : '—'}</span><span className="text-[10px] uppercase tracking-wide text-slate-400">Last trade · USD</span></div>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${quoteFresh ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}><span className={`h-1.5 w-1.5 rounded-full ${quoteFresh ? 'bg-emerald-500' : 'bg-amber-500'}`} />{!connected ? 'Disconnected · reconnecting' : quoteFresh ? 'Live' : 'Stale'}</span>
      </div>
    </div>
    {error && <p role="status" className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900">{error} Chart-based trigger placement is paused until a fresh quote arrives.</p>}
    <div className="market-subbar">
      <div className="market-source"><span className="market-source-dot"/>Kraken spot <span>·</span> {data?.candles.length ?? 0} candles <span className="market-source-detail" title="Interim candles use ticker samples and are corrected by periodic OHLC snapshots">· Live reference data</span></div>
      <button type="button" className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${placing ? 'border-teal-700 bg-teal-700 text-white' : 'border-teal-200 bg-teal-50 text-teal-900 hover:bg-teal-100'}`} disabled={!canPlace} onClick={() => setPlacing((current) => !current)}>
        {placing ? 'Click chart to place · Cancel' : 'Add price trigger'}
      </button>
    </div>
    {chartLines.length > 0 && <div aria-label="Chart price levels" className="flex flex-wrap gap-2 border-b px-4 py-2">
      {chartLines.map((line) => <span key={line.id} className="inline-flex items-center gap-2 rounded border bg-background px-2 py-1 text-xs tabular-nums">
        <span aria-hidden="true" className="h-0.5 w-4" style={{ backgroundColor: line.color }} />{line.title}: ${line.price.toLocaleString(undefined, { maximumFractionDigits: 6 })}
      </span>)}
    </div>}
      <div className="market-chart">
      {data?.candles.length ? <CandleChart key={`${asset}:${interval}`} candles={data.candles} interval={interval} lines={chartLines} fills={fills} placingTrigger={placing} onStopDrop={(lineId, price) => {
        const side = lineId.replace(/^(position|stop)-/, '') as 'long' | 'short';
        if (side === 'long' || side === 'short') setPendingStop({ side, price: Number(price.toFixed(6)) });
      }} onPlaceTrigger={(price) => {
        if (data.currentPrice === null) return;
        onPlaceTrigger(price, data.currentPrice);
        setPlacing(false);
      }} /> : <div className="flex h-full min-h-[300px] items-center justify-center text-sm text-muted-foreground">Loading public Kraken candles…</div>}
    </div>
    {pendingStop && <div role="dialog" aria-label="Confirm stop level" className="mx-3 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs">
      <span>Preview {pendingStop.side.toUpperCase()} stop at <strong>${pendingStop.price.toLocaleString(undefined, { maximumFractionDigits: 6 })}</strong> for the remaining position.</span>
      <span className="flex gap-2"><button type="button" className="rounded border px-2 py-1" onClick={() => setPendingStop(null)}>Discard</button><button type="button" className="rounded bg-amber-800 px-2 py-1 text-white disabled:opacity-50" disabled={orderPending || !quoteFresh} onClick={() => void confirmStop()}>{orderPending ? 'Saving…' : 'Confirm stop'}</button></span>
    </div>}
    <div className="market-dock"><div className="market-dock-tabs" role="tablist" aria-label="Trading controls" onKeyDown={(event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
      const current = tabs.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      event.preventDefault(); tabs[next]?.focus(); tabs[next]?.click();
    }}>
      <button id="positions-tab" role="tab" aria-controls="positions-panel" aria-selected={dock === 'positions'} onClick={() => setDock('positions')}><Wallet size={14}/>Positions <span>{(portfolio?.positions ?? []).filter((position) => position.asset === asset).length}</span></button>
      <button id="orders-tab" role="tab" aria-controls="orders-panel" aria-selected={dock === 'orders'} onClick={() => setDock('orders')}><ListOrdered size={14}/>Orders <span>{orders.filter((order) => order.asset === asset && (order.status === 'open' || order.status === 'filling')).length}</span></button>
      <button id="ticket-tab" role="tab" aria-controls="ticket-panel" aria-selected={dock === 'ticket'} onClick={() => setDock('ticket')}><Plus size={14}/>Place order</button>
      <span className="dock-buying-power">Buying power <b>${portfolio?.account.availableBuyingPower ? Number(portfolio.account.availableBuyingPower).toLocaleString(undefined, { maximumFractionDigits: 2 }) : '—'}</b></span>
    </div>
    <div id="positions-panel" role="tabpanel" aria-labelledby="positions-tab" hidden={dock !== 'positions'}>    <section aria-label="Selected market positions" className="border-b px-4 py-3">
      <div className="mb-2 flex items-center justify-between"><strong className="text-xs">{asset}/USD position management</strong>{canTrade && (portfolio?.positions ?? []).some((position) => position.asset === asset) && <button type="button" className="rounded border border-red-300 px-2 py-1 text-xs text-red-700 disabled:opacity-50" disabled={orderPending || !quoteFresh} onClick={() => void closeAllAssetPositions()}>Close all {asset}</button>}</div>
      <div className="grid gap-2 sm:grid-cols-2">
      {(portfolio?.positions ?? []).filter((position) => position.asset === asset).map((position) => <div key={position.side} className="rounded-lg border p-3 text-xs">
        <div className="flex items-center justify-between"><strong>{asset}/USD · {position.side.toUpperCase()}</strong><span className={position.unrealizedPnl && Number(position.unrealizedPnl) >= 0 ? 'text-emerald-700' : 'text-red-700'}>Unrealized P/L {position.unrealizedPnl === null ? 'Unavailable' : `$${Number(position.unrealizedPnl).toFixed(2)}`}</span></div>
        <div className="mt-2 grid grid-cols-2 gap-1 text-muted-foreground"><span>Quantity: {position.quantity}</span><span>Average entry: ${Number(position.averageEntryPrice).toLocaleString()}</span><span>Mark: {position.markPrice === null ? 'Stale' : `$${Number(position.markPrice).toLocaleString()}`}</span><span>Est. close: {position.estimatedClosePrice === null ? '—' : `$${Number(position.estimatedClosePrice).toLocaleString()}`}</span></div>
        {canTrade && <div className="mt-2 flex flex-wrap gap-2"><button type="button" className="rounded border px-2 py-1 disabled:opacity-50" disabled={orderPending || !quoteFresh} onClick={() => void closePosition(position.side, (Number(position.quantity) / 2).toFixed(8).replace(/0+$/, '').replace(/\.$/, ''), false)}>Reduce 50%</button><button type="button" className="rounded border border-red-300 px-2 py-1 text-red-700 disabled:opacity-50" disabled={orderPending || !quoteFresh} onClick={() => void closePosition(position.side, position.quantity, true)}>Close {position.side}</button>{stops.some((stop) => stop.side === position.side && stop.status === 'active') ? <button type="button" className="rounded border border-red-200 px-2 py-1 text-red-700" disabled={orderPending} onClick={() => void removeStop(position.side)}>Remove stop</button> : <span className="self-center text-muted-foreground">Drag entry line to set stop</span>}</div>}
      </div>)}
      {!(portfolio?.positions ?? []).some((position) => position.asset === asset) && <p className="text-xs text-muted-foreground">No open {asset} positions. Executed paper trades will appear here and on the chart.</p>}
      </div>
    </section>
</div>
    <div id="ticket-panel" role="tabpanel" aria-labelledby="ticket-tab" hidden={dock !== 'ticket'} className="market-ticket">
      <form onSubmit={(event) => void submitLimitOrder(event)} className="mt-3 flex flex-wrap items-end gap-2">
        <label>Side<select aria-label="Limit order side" className="ml-2 rounded border px-2 py-1" value={orderSide} onChange={(event) => setOrderSide(event.target.value as 'long' | 'short')}><option value="long">LONG / buy</option><option value="short">SHORT / sell</option></select></label>
        <label>Quantity<input aria-label="Limit order quantity" className="ml-2 w-28 rounded border px-2 py-1" type="text" inputMode="decimal" value={orderQuantity} onChange={(event) => setOrderQuantity(event.target.value)} required /></label>
        <label>Limit USD<input aria-label="Limit order price" className="ml-2 w-32 rounded border px-2 py-1" type="text" inputMode="decimal" value={limitPrice} onChange={(event) => setLimitPrice(event.target.value)} required /></label>
        <label className="flex items-center gap-1"><input type="checkbox" checked={reduceOnly} onChange={(event) => setReduceOnly(event.target.checked)} />Reduce only</label>
        <button type="submit" className="rounded bg-primary px-3 py-1 text-primary-foreground disabled:opacity-50" disabled={!canTrade || !canPlace || orderPending}>{orderPending ? 'Working…' : 'Place limit'}</button>
      </form>
      <p className="mt-2 text-xs text-muted-foreground">Unleveraged paper order. Open orders reserve buying power; fills use fresh Kraken quotes plus simulated fees and slippage.</p>
      <p className="mt-1 text-xs text-muted-foreground">Available buying power: ${portfolio?.account.availableBuyingPower ?? '—'}. A fill can be rejected if the account or position changes while the order is open.</p>
    </div>
    <div id="orders-panel" role="tabpanel" aria-labelledby="orders-tab" hidden={dock !== 'orders'} className="market-orders">
      <strong>Limit orders</strong>
      {orders.filter((order) => order.asset === asset).length === 0 && <span className="ml-2 text-muted-foreground">No orders yet</span>}
      <div className="mt-1 flex max-h-32 flex-wrap gap-2 overflow-y-auto">{[...orders.filter((order) => order.asset === asset && (order.status === 'open' || order.status === 'filling')), ...orders.filter((order) => order.asset === asset && order.status !== 'open' && order.status !== 'filling').slice(0, 5)].map((order) => <span key={order.id} className="inline-flex items-center gap-2 rounded border px-2 py-1">
        {order.status.toUpperCase()} {order.side.toUpperCase()} {order.quantity} {order.asset}/USD @ ${order.limitPrice}
        {order.rejectReason && <span className="text-red-600">{order.rejectReason}</span>}
        {canTrade && order.status === 'open' && <button type="button" className="underline disabled:opacity-50" disabled={orderPending} onClick={() => void cancelLimitOrder(order.id)}>Cancel</button>}
      </span>)}</div>
    </div>
      {orderMessage && <p role="status" className="market-order-message">{orderMessage}</p>}
    </div>
    <div className="flex justify-end border-t px-3 py-1 text-[10px] text-muted-foreground"><a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">Charting by TradingView</a></div>
  </section>;
}
