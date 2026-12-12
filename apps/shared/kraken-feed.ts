import {
  DEFAULT_PRICE_MAX_AGE_MS,
  MarketFeedStatusModel,
  MarketQuoteModel,
  PAPER_ASSETS,
  currentPriceMaxAgeMs,
  decimalToScaled,
  forceCloseShortsAtRiskLimit,
  quoteIsFresh,
  type KrakenQuote,
  type PaperAsset,
} from "./paper-portfolio";

const REFRESH_INTERVAL_MS = 5_000;
const TICKER_URL = "https://api.kraken.com/0/public/Ticker";
const OHLC_URL = "https://api.kraken.com/0/public/OHLC";
const pairs: Record<PaperAsset, string> = { BTC: "XBTUSD", ETH: "ETHUSD", SOL: "SOLUSD" };
const OHLC_PAIR: Record<PaperAsset, string> = { BTC: "BTC/USD", ETH: "ETH/USD", SOL: "SOL/USD" };
export const KRAKEN_OHLC_INTERVALS = [1, 5, 15, 30, 60, 240, 1440, 10080, 21600] as const;
export type KrakenOhlcInterval = typeof KRAKEN_OHLC_INTERVALS[number];
export type KrakenCandle = { time: number; open: number; high: number; low: number; close: number; volume: number; count: number };
export type KrakenCandlesResult = { asset: PaperAsset; interval: KrakenOhlcInterval; candles: KrakenCandle[]; capturedAt: Date; stale: boolean; lastError: string | null };
type KrakenTicker = { a?: unknown[]; b?: unknown[]; c?: unknown[] };
type KrakenTickerResponse = { error?: unknown; result?: Record<string, KrakenTicker> };
type KrakenOhlcResponse = { error?: unknown; result?: Record<string, unknown> };
const candleCache = new Map<string, { value: KrakenCandlesResult; expiresAt: number }>();

function candleNumber(value: unknown, field: string) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`Kraken returned an invalid candle ${field}`);
  return number;
}

export async function getKrakenCandles(asset: PaperAsset, interval: KrakenOhlcInterval): Promise<KrakenCandlesResult> {
  const cacheKey = `${asset}:${interval}`;
  const cached = candleCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  const params = new URLSearchParams({ pair: OHLC_PAIR[asset], interval: String(interval), assetVersion: "1" });
  try {
    const response = await fetch(`${OHLC_URL}?${params}`, { signal: AbortSignal.timeout(8_000), headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Kraken OHLC data returned HTTP ${response.status}`);
    const payload = await response.json() as KrakenOhlcResponse;
    if (Array.isArray(payload.error) && payload.error.length > 0) throw new Error("Kraken returned a market data error");
    if (!payload.result || typeof payload.result !== "object") throw new Error("Kraken returned an invalid OHLC response");
    const key = Object.keys(payload.result).find((name) => name !== "last");
    const rows = key ? payload.result[key] : undefined;
    if (!Array.isArray(rows)) throw new Error(`Kraken returned no OHLC candles for ${asset}/USD`);
    const candles = (rows as unknown[][]).map((row) => {
      if (row.length < 8) throw new Error("Kraken returned an incomplete OHLC candle");
      const candle: KrakenCandle = {
        time: candleNumber(row[0], "time"),
        open: candleNumber(row[1], "open"),
        high: candleNumber(row[2], "high"),
        low: candleNumber(row[3], "low"),
        close: candleNumber(row[4], "close"),
        volume: candleNumber(row[6], "volume"),
        count: candleNumber(row[7], "trade count"),
      };
      if (candle.time <= 0 || candle.open <= 0 || candle.high <= 0 || candle.low <= 0 || candle.close <= 0 || candle.volume < 0 || candle.count < 0) {
        throw new Error("Kraken returned an out-of-range OHLC candle");
      }
      return candle;
    });
    if (candles.length === 0) throw new Error(`Kraken returned no OHLC candles for ${asset}/USD`);
    const value: KrakenCandlesResult = { asset, interval, candles, capturedAt: new Date(), stale: false, lastError: null };
    candleCache.set(cacheKey, { value, expiresAt: Date.now() + 3_500 });
    return value;
  } catch (error) {
    if (cached) return { ...cached.value, stale: true, lastError: error instanceof Error ? error.message.slice(0, 240) : "Market data request failed" };
    throw error;
  }
}

function assetForPairKey(key: string): PaperAsset | undefined {
  const normalized = key.toUpperCase().replace(/[^A-Z]/g, "").replace(/^X(?=XBT|ETH|SOL)/, "").replace(/Z?USD$/, "USD").replaceAll("XBT", "BTC");
  for (const asset of PAPER_ASSETS) {
    if (normalized.includes(`${asset}USD`)) return asset;
  }
  return undefined;
}

function numericString(value: unknown, field: string) {
  if (typeof value !== "string" && typeof value !== "number") throw new Error(`Kraken ticker omitted ${field}`);
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`Kraken ticker returned an invalid ${field}`);
  return String(value);
}

export class KrakenSpotFeed {
  private readonly cache = new Map<PaperAsset, KrakenQuote>();
  private refreshTimer: ReturnType<typeof setInterval> | undefined;
  private activeRefresh: Promise<void> | undefined;

  async refresh() {
    if (this.activeRefresh) return this.activeRefresh;
    this.activeRefresh = this.fetchAndPersist().finally(() => { this.activeRefresh = undefined; });
    return this.activeRefresh;
  }

  private async fetchAndPersist() {
    const params = new URLSearchParams({ pair: Object.values(pairs).join(","), assetVersion: "1" });
    try {
      const response = await fetch(`${TICKER_URL}?${params}`, { signal: AbortSignal.timeout(5_000), headers: { accept: "application/json" } });
      if (!response.ok) throw new Error(`Kraken market data returned HTTP ${response.status}`);
      const payload = await response.json() as KrakenTickerResponse;
      if (Array.isArray(payload.error) && payload.error.length > 0) throw new Error("Kraken returned a market data error");
      if (!payload.result || typeof payload.result !== "object") throw new Error("Kraken returned an invalid ticker response");
      const byAsset = new Map<PaperAsset, KrakenTicker>();
      for (const [key, ticker] of Object.entries(payload.result)) {
        const asset = assetForPairKey(key);
        if (asset) byAsset.set(asset, ticker);
      }
      const capturedAt = new Date();
      const quotes: KrakenQuote[] = PAPER_ASSETS.map((asset) => {
        const ticker = byAsset.get(asset);
        if (!ticker) throw new Error(`Kraken did not return ${asset}/USD`);
        const bid = numericString(ticker.b?.[0], "bid");
        const ask = numericString(ticker.a?.[0], "ask");
        const last = numericString(ticker.c?.[0], "last trade price");
        if (decimalToScaled(bid, 6) > decimalToScaled(ask, 6)) throw new Error(`Kraken returned a crossed ${asset}/USD quote`);
        return { asset, symbol: `${asset}/USD`, bid, ask, last, capturedAt };
      });
      await Promise.all(quotes.map(async (quote) => {
        await MarketQuoteModel.findOneAndUpdate(
          { asset: quote.asset },
          { $set: { symbol: quote.symbol, bid: quote.bid, ask: quote.ask, last: quote.last, capturedAt: quote.capturedAt } },
          { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
        );
        this.cache.set(quote.asset, quote);
      }));
      await MarketFeedStatusModel.findOneAndUpdate(
        { _id: "kraken-spot" },
        { $set: { source: "Kraken public spot ticker", status: "healthy", lastSuccessAt: capturedAt }, $unset: { lastError: 1 } },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
      );
      await Promise.all(quotes.map((quote) => forceCloseShortsAtRiskLimit(quote).catch((error) => {
        console.error(`[executor] forced paper close failed for ${quote.asset}`, error);
      })));
    } catch (error) {
      const storedQuotes = await MarketQuoteModel.find({ asset: { $in: PAPER_ASSETS } }).select("capturedAt").lean().catch(() => []);
      const lastSuccessfulQuote = [...this.cache.values()].some((quote) => quoteIsFresh(quote)) || storedQuotes.some((quote) => quoteIsFresh(quote as Pick<KrakenQuote, "capturedAt">));
      await MarketFeedStatusModel.findOneAndUpdate(
        { _id: "kraken-spot" },
        {
          $set: {
            source: "Kraken public spot ticker",
            status: lastSuccessfulQuote ? "stale" : "unavailable",
            lastErrorAt: new Date(),
            lastError: error instanceof Error ? error.message.slice(0, 240) : "Market data request failed",
          },
          $setOnInsert: { lastSuccessAt: null },
        },
        { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
      ).catch((statusError) => console.error("[executor] could not persist market feed status", statusError));
      throw error;
    }
  }

  async start() {
    await MarketFeedStatusModel.findOneAndUpdate(
      { _id: "kraken-spot" },
      { $setOnInsert: { source: "Kraken public spot ticker", status: "connecting" } },
      { upsert: true, returnDocument: "after", setDefaultsOnInsert: true },
    );
    await this.refresh().catch((error) => console.error("[executor] initial Kraken quote fetch failed", error));
    if (!this.refreshTimer) {
      this.refreshTimer = setInterval(() => {
        void this.refresh().catch((error) => console.error("[executor] Kraken market data refresh failed", error));
      }, REFRESH_INTERVAL_MS);
    }
  }

  stop() {
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = undefined;
  }

  async getQuote(asset: string): Promise<KrakenQuote> {
    if (!PAPER_ASSETS.includes(asset as PaperAsset)) throw new Error(`Unsupported paper asset: ${asset}`);
    const normalized = asset as PaperAsset;
    let quote = this.cache.get(normalized);
    if (!quote) {
      const stored = await MarketQuoteModel.findOne({ asset: normalized }).lean() as unknown as KrakenQuote | null;
      if (stored) {
        quote = stored;
        this.cache.set(normalized, stored);
      }
    }
    if (!quote || !quoteIsFresh(quote)) throw new Error(`No fresh Kraken quote is available for ${normalized}`);
    return quote;
  }

  async getPrice(asset: string) {
    const quote = await this.getQuote(asset);
    return { price: Number(quote.last), timestamp: new Date(quote.capturedAt).getTime() };
  }
}

export function krakenRefreshIntervalMs() {
  return REFRESH_INTERVAL_MS;
}

export { DEFAULT_PRICE_MAX_AGE_MS, currentPriceMaxAgeMs };
