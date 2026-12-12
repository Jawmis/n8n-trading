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
const pairs: Record<PaperAsset, string> = { BTC: "XBTUSD", ETH: "ETHUSD", SOL: "SOLUSD" };
type KrakenTicker = { a?: unknown[]; b?: unknown[]; c?: unknown[] };
type KrakenTickerResponse = { error?: unknown; result?: Record<string, KrakenTicker> };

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
