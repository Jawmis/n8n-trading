import { useEffect, useRef } from 'react';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  createSeriesMarkers,
  HistogramSeries,
  LineStyle,
  type AutoscaleInfoProvider,
  type CandlestickData,
  type HistogramData,
  type SeriesMarker,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { MarketCandle, MarketInterval, WorkflowPaperFill } from '@/lib/http';

export type ChartPriceLine = { id: string; price: number; color: string; title: string; dashed?: boolean; draggable?: boolean };

type CandleChartProps = {
  candles: MarketCandle[];
  interval: MarketInterval;
  lines: ChartPriceLine[];
  fills: WorkflowPaperFill[];
  placingTrigger: boolean;
  onPlaceTrigger: (price: number) => void;
  onStopDrop: (lineId: string, price: number) => void;
};

export function CandleChart({ candles, interval, lines, fills, placingTrigger, onPlaceTrigger, onStopDrop }: CandleChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<ReturnType<typeof createChart> | null>(null);
  const candleSeriesRef = useRef<ReturnType<ReturnType<typeof createChart>['addSeries']> | null>(null);
  const volumeSeriesRef = useRef<ReturnType<ReturnType<typeof createChart>['addSeries']> | null>(null);
  const placeTriggerRef = useRef(onPlaceTrigger);
  const placingTriggerRef = useRef(placingTrigger);
  const priceLinesRef = useRef(lines);
  const stopDropRef = useRef(onStopDrop);
  const previousCandles = useRef<MarketCandle[]>([]);
  const fitted = useRef(false);
  const intervalSeconds = interval * 60;

  useEffect(() => { placeTriggerRef.current = onPlaceTrigger; }, [onPlaceTrigger]);
  useEffect(() => { placingTriggerRef.current = placingTrigger; }, [placingTrigger]);
  useEffect(() => { stopDropRef.current = onStopDrop; }, [onStopDrop]);
  priceLinesRef.current = lines;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    fitted.current = false; previousCandles.current = [];
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: '#ffffff' }, textColor: '#64748b', attributionLogo: true },
      grid: { vertLines: { color: '#f1f5f9' }, horzLines: { color: '#f1f5f9' } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: '#94a3b8', style: LineStyle.Dashed }, horzLine: { color: '#94a3b8', style: LineStyle.Dashed } },
      rightPriceScale: { borderColor: '#e2e8f0', scaleMargins: { top: 0.08, bottom: 0.06 } },
      timeScale: { borderColor: '#e2e8f0', timeVisible: true, secondsVisible: false, rightOffset: 6 },
      handleScroll: true,
      handleScale: true,
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      upColor: '#0f9f83', downColor: '#e45c69', borderVisible: false,
      wickUpColor: '#0f9f83', wickDownColor: '#e45c69', lastValueVisible: true,
      autoscaleInfoProvider: ((original) => {
        const base = original();
        const levels = priceLinesRef.current.map((line) => line.price).filter((price) => Number.isFinite(price) && price > 0);
        if (!levels.length) return base;
        const minValue = Math.min(base?.priceRange?.minValue ?? Number.POSITIVE_INFINITY, ...levels);
        const maxValue = Math.max(base?.priceRange?.maxValue ?? Number.NEGATIVE_INFINITY, ...levels);
        return { priceRange: { minValue, maxValue }, margins: { above: 14, below: 14 } };
      }) satisfies AutoscaleInfoProvider,
    });
    chart.addPane();
    chart.panes()[1]?.setHeight(76);
    const volumeSeries = chart.addSeries(HistogramSeries, {
      priceScaleId: 'volume', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false,
    }, 1);
    chart.priceScale('volume', 1).applyOptions({ visible: false, scaleMargins: { top: 0.08, bottom: 0 } });

    chart.subscribeClick((event) => {
      if (!event.point || event.paneIndex !== 0 || !placingTriggerRef.current) return;
      const price = candleSeries.coordinateToPrice(event.point.y);
      if (price !== null && Number.isFinite(price) && price > 0) placeTriggerRef.current(price);
    });
    let draggedStopId: string | null = null;
    let previewLine: ReturnType<typeof candleSeries.createPriceLine> | null = null;
    const move = (event: PointerEvent) => {
      if (!draggedStopId || !host) return;
      const rect = host.getBoundingClientRect();
      const price = candleSeries.coordinateToPrice(event.clientY - rect.top);
      if (price === null || !Number.isFinite(price) || price <= 0) return;
      if (previewLine) candleSeries.removePriceLine(previewLine);
      previewLine = candleSeries.createPriceLine({ price, color: '#f59e0b', lineWidth: 3, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'Stop preview · confirm below' });
      host.style.cursor = 'ns-resize';
    };
    const finish = (event: PointerEvent) => {
      if (!draggedStopId || !host) return;
      const rect = host.getBoundingClientRect();
      const price = candleSeries.coordinateToPrice(event.clientY - rect.top);
      const lineId = draggedStopId;
      draggedStopId = null;
      host.style.cursor = '';
      if (previewLine) candleSeries.removePriceLine(previewLine);
      previewLine = null;
      if (price !== null && Number.isFinite(price) && price > 0) stopDropRef.current(lineId, price);
    };
    const startDrag = (event: PointerEvent) => {
      if (event.button !== 0 || placingTriggerRef.current || !host) return;
      const rect = host.getBoundingClientRect();
      const y = event.clientY - rect.top;
      const nearest = priceLinesRef.current.filter((line) => line.draggable).map((line) => ({ line, coordinate: candleSeries.priceToCoordinate(line.price) })).filter((item) => item.coordinate !== null).sort((a, b) => Math.abs(a.coordinate! - y) - Math.abs(b.coordinate! - y))[0];
      if (nearest && Math.abs(nearest.coordinate! - y) <= 14) { draggedStopId = nearest.line.id; event.preventDefault(); }
    };
    host.addEventListener('pointerdown', startDrag);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;
    volumeSeriesRef.current = volumeSeries;
    return () => {
      host.removeEventListener('pointerdown', startDrag);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
  }, []);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    const volumeSeries = volumeSeriesRef.current;
    if (!candleSeries || !volumeSeries || candles.length === 0) return;
    const candleData: CandlestickData<UTCTimestamp>[] = candles.map((candle) => ({
      time: Math.floor(candle.time) as UTCTimestamp,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
    }));
    const volumeData: HistogramData<UTCTimestamp>[] = candles.map((candle) => ({
      time: Math.floor(candle.time) as UTCTimestamp,
      value: candle.volume,
      color: candle.close >= candle.open ? 'rgba(15,159,131,0.42)' : 'rgba(228,92,105,0.42)',
    }));
    const previous = previousCandles.current;
    const incremental = previous.length > 0 && candles.length >= previous.length && candles.length <= previous.length + 1 && previous.slice(0, -1).every((candle, index) => candle === candles[index]);
    if (incremental) {
      for (let index = previous.length - 1; index < candleData.length; index++) { candleSeries.update(candleData[index]); volumeSeries.update(volumeData[index]); }
    } else { candleSeries.setData(candleData); volumeSeries.setData(volumeData); }
    previousCandles.current = candles;
  }, [candles]);

  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries || candles.length === 0 || fitted.current) return;
    fitted.current = true;
    chart.timeScale().fitContent();
  }, [interval, candles.length]);

  useEffect(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    if (!chart || !candleSeries) return;
    const prices: ReturnType<typeof candleSeries.createPriceLine>[] = [];
    for (const line of lines) {
      if (!Number.isFinite(line.price) || line.price <= 0) continue;
      prices.push(candleSeries.createPriceLine({
        price: line.price,
        color: line.color,
        lineWidth: 2,
        lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid,
        axisLabelVisible: true,
        title: line.title,
      }));
    }
    return () => prices.forEach((priceLine) => candleSeries.removePriceLine(priceLine));
  }, [lines]);

  useEffect(() => {
    const candleSeries = candleSeriesRef.current;
    if (!candleSeries) return;
    const candleTimes = new Set(candles.map((candle) => Math.floor(candle.time)));
    const markers: SeriesMarker<UTCTimestamp>[] = fills.flatMap((fill) => {
      const createdAt = new Date(fill.createdAt).getTime();
      if (!Number.isFinite(createdAt)) return [];
      const time = Math.floor(Math.floor(createdAt / 1000 / intervalSeconds) * intervalSeconds);
      if (!candleTimes.has(time)) return [];
      const result = fill.result ?? {};
      const closing = result.effect === 'reduce-only';
      const side = fill.side;
      return [{
        time: time as UTCTimestamp,
        position: (side === 'long' ? 'belowBar' : 'aboveBar') as 'belowBar' | 'aboveBar',
        shape: (side === 'long' ? 'arrowUp' : 'arrowDown') as 'arrowUp' | 'arrowDown',
        color: side === 'long' ? '#0f9f83' : '#e45c69',
        text: `${closing ? 'CLOSE ' : ''}${side.toUpperCase()}`,
      }];
    }).sort((left, right) => Number(left.time) - Number(right.time));
    const markerPlugin = createSeriesMarkers(candleSeries, markers);
    return () => markerPlugin.setMarkers([]);
  }, [candles, fills, intervalSeconds]);

  return <><button type="button" className="absolute right-5 top-4 z-10 rounded border bg-white px-2 py-1 text-xs" onClick={() => chartRef.current?.timeScale().scrollToRealTime()}>Return to live</button><div className={`h-full min-h-[280px] w-full ${placingTrigger ? 'cursor-crosshair' : ''}`} ref={hostRef} aria-label="Kraken market candlestick chart" /></>;
}
