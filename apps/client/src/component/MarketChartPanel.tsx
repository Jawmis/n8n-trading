import { useCallback, useEffect, useMemo, useState } from 'react';
import { SUPPORTED_ASSETS } from 'common/types';
import { apiGetMarketCandles, apiGetPaperPortfolio, apiListWorkflowPaperFills, type MarketCandles, type MarketInterval, type PaperPortfolio, type WorkflowPaperFill } from '@/lib/http';
import { CandleChart, type ChartPriceLine } from '@/component/CandleChart';

const intervals: Array<{ value: MarketInterval; label: string }> = [
  { value: 1, label: '1m' }, { value: 5, label: '5m' }, { value: 15, label: '15m' },
  { value: 30, label: '30m' }, { value: 60, label: '1h' }, { value: 240, label: '4h' },
  { value: 1440, label: '1d' }, { value: 10080, label: '1w' },
];

export function MarketChartPanel({ workflowId, asset, onAssetChange, lines, canEdit, onPlaceTrigger }: {
  workflowId: string; asset: string; onAssetChange: (asset: string) => void;
  lines: ChartPriceLine[]; canEdit: boolean; onPlaceTrigger: (price: number, currentPrice: number) => void;
}) {
  const [interval, setInterval] = useState<MarketInterval>(15);
  const [data, setData] = useState<MarketCandles | null>(null);
  const [fills, setFills] = useState<WorkflowPaperFill[]>([]);
  const [portfolio, setPortfolio] = useState<PaperPortfolio | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [placing, setPlacing] = useState(false);

  const refresh = useCallback(async () => {
    const results = await Promise.allSettled([
      apiGetMarketCandles(asset, interval),
      apiListWorkflowPaperFills(workflowId, asset),
      apiGetPaperPortfolio(),
    ]);
    const candleResult = results[0];
    if (candleResult.status === 'fulfilled') { setData(candleResult.value); setError(candleResult.value.lastError); }
    else setError('Market data could not be refreshed. Showing the last candles received.');
    if (results[1].status === 'fulfilled') setFills(results[1].value);
    if (results[2].status === 'fulfilled') setPortfolio(results[2].value);
  }, [asset, interval, workflowId]);

  useEffect(() => {
    let active = true;
    const poll = async () => { if (active) await refresh(); };
    void poll();
    const timer = window.setInterval(poll, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [refresh]);

  useEffect(() => { if (!data?.quoteFresh) setPlacing(false); }, [data?.quoteFresh]);

  const positionLines: ChartPriceLine[] = useMemo(() => (portfolio?.positions ?? [])
    .filter((position) => position.asset === asset)
    .map((position) => ({ id: `position-${position.side}`, price: Number(position.averageEntryPrice), color: position.side === 'long' ? '#0f9f83' : '#e45c69', title: `Account ${position.side.toUpperCase()} entry` })), [portfolio?.positions, asset]);
  const chartLines = useMemo(() => [...lines, ...positionLines], [lines, positionLines]);
  const latest = data?.candles?.at(-1);
  const canPlace = canEdit && !!data?.quoteFresh && data.currentPrice !== null && data.candles.length > 0;

  return <section className="flex h-full min-h-[420px] flex-col border-r bg-background" aria-label="Market chart workspace">
    <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
      <div className="flex items-center gap-3">
        <label className="text-sm font-medium">Market
          <select aria-label="Chart market" className="ml-2 rounded border bg-background px-2 py-1" value={asset} onChange={(event) => { setPlacing(false); onAssetChange(event.target.value); }}>
            {SUPPORTED_ASSETS.map((symbol) => <option key={symbol} value={symbol}>{symbol}/USD</option>)}
          </select>
        </label>
        <label className="text-sm">Interval
          <select aria-label="Candle interval" className="ml-2 rounded border bg-background px-2 py-1" value={interval} onChange={(event) => setInterval(Number(event.target.value) as MarketInterval)}>
            {intervals.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-3 text-sm">
        <span className="font-semibold tabular-nums">{data?.currentPrice ? `$${data.currentPrice.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : latest ? `$${latest.close.toLocaleString(undefined, { maximumFractionDigits: 2 })}` : '—'}</span>
        <span className={`rounded-full px-2 py-1 text-xs ${data?.quoteFresh && !data.stale ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'}`}>{data?.quoteFresh && !data.stale ? 'Live quote' : 'Stale data'}</span>
      </div>
    </div>
    {error && <p role="status" className="border-b bg-amber-50 px-4 py-2 text-xs text-amber-900">{error} Chart-based trigger placement is paused until a fresh quote arrives.</p>}
    <div className="flex items-center justify-between gap-3 border-b px-4 py-2">
      <div className="text-xs text-muted-foreground">{data?.candles.length ?? 0} Kraken candles · refreshes every 5 seconds · simulated fills shown</div>
      <button type="button" className={`rounded border px-3 py-1 text-xs ${placing ? 'border-primary bg-primary text-primary-foreground' : ''}`} disabled={!canPlace} onClick={() => setPlacing((current) => !current)}>
        {placing ? 'Click chart to place · Cancel' : 'Add price trigger'}
      </button>
    </div>
    {chartLines.length > 0 && <div aria-label="Chart price levels" className="flex flex-wrap gap-2 border-b px-4 py-2">
      {chartLines.map((line) => <span key={line.id} className="inline-flex items-center gap-2 rounded border bg-background px-2 py-1 text-xs tabular-nums">
        <span aria-hidden="true" className="h-0.5 w-4" style={{ backgroundColor: line.color }} />{line.title}: ${line.price.toLocaleString(undefined, { maximumFractionDigits: 6 })}
      </span>)}
    </div>}
    <div className="relative min-h-0 flex-1 p-2">
      {data?.candles.length ? <CandleChart candles={data.candles} interval={interval} lines={chartLines} fills={fills} placingTrigger={placing} onPlaceTrigger={(price) => {
        if (data.currentPrice === null) return;
        onPlaceTrigger(price, data.currentPrice);
        setPlacing(false);
      }} /> : <div className="flex h-full min-h-[300px] items-center justify-center text-sm text-muted-foreground">Loading public Kraken candles…</div>}
    </div>
    <div className="flex justify-end border-t px-3 py-1 text-[10px] text-muted-foreground"><a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">Charting by TradingView</a></div>
  </section>;
}
