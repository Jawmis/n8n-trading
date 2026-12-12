import type { WorkflowNodeLike } from "../execute";
import { validateTradeRisk } from "../risk";
import { RequestLimitModel, RuntimeControlModel } from "db/client";
import { paperReferencePrice } from "../paper";
import { AccountApi, ApiClient, MarketHelper, OrderApi, SignerClient, resolveNetworkFromEnv } from "lighter-ts-sdk";
const assets = new Set(["SOL", "BTC", "ETH"]);
function lighterRequestTimeoutMs() {
  const value = Number(process.env.LIGHTER_REQUEST_TIMEOUT_MS ?? 20_000);
  return Number.isFinite(value) && value >= 1_000 ? Math.min(value, 30_000) : 20_000;
}
export interface LighterOrder { asset: "SOL" | "BTC" | "ETH"; quantity: number; side: "long" | "short"; price?: number; clientOrderIndex?: number; leverage?: number; reduceOnly?: boolean; apiKey: string; accountIndex: string | number; apiIndex: string | number; }
export interface LighterClient { getMarketPrice(asset: string): Promise<{ price: number; priceDecimals?: number; quantityDecimals?: number }>; getPositionNotional?: (asset: string) => Promise<number>; placeOrder(order: LighterOrder & { price: number }): Promise<unknown>; getOrderStatus?: (asset: string, orderId: number) => Promise<unknown>; cancelOrder?: (asset: string, orderId: number) => Promise<unknown>; close?: () => Promise<void>; }

type Market = { helper: MarketHelper; priceDecimals: number; quantityDecimals: number };
type OrderBookSummary = { symbol: string; market_id: number };

export function normalizeOrderBooks(response: unknown): OrderBookSummary[] {
  if (Array.isArray(response)) return response as OrderBookSummary[];
  if (response && typeof response === "object" && Array.isArray((response as { order_books?: unknown }).order_books)) {
    return (response as { order_books: OrderBookSummary[] }).order_books;
  }
  return [];
}

/** Signed production adapter backed by the Lighter SDK's WASM signer. */
export class SdkLighterClient implements LighterClient {
  private readonly apiClient: ApiClient;
  private readonly orderApi: OrderApi;
  private readonly accountApi: AccountApi;
  private readonly signer?: SignerClient;
  private readonly accountIndex: number;
  private readonly markets = new Map<string, Market>();

  constructor(credentials: { apiPrivateKey?: string; apiKey?: string; accountIndex: string | number; apiIndex: string | number }) {
    const network = resolveNetworkFromEnv();
    const apiUrl = process.env.LIGHTER_API_URL || network.apiUrl;
    this.apiClient = new ApiClient({ host: apiUrl, timeout: lighterRequestTimeoutMs() });
    this.orderApi = new OrderApi(this.apiClient);
    this.accountApi = new AccountApi(this.apiClient);
    this.accountIndex = Number(credentials.accountIndex);
    const privateKey = credentials.apiPrivateKey ?? credentials.apiKey;
    if (privateKey) {
      this.signer = new SignerClient({ url: apiUrl, network, privateKey, accountIndex: Number(credentials.accountIndex), apiKeyIndex: Number(credentials.apiIndex) });
    }
  }

  private async market(asset: string) {
    const normalized = asset.toUpperCase();
    const cached = this.markets.get(normalized);
    if (cached) return cached;
    const books = normalizeOrderBooks(await this.orderApi.getOrderBooks());
    const book = books.find((candidate) => candidate.symbol.toUpperCase() === normalized || candidate.symbol.toUpperCase().startsWith(`${normalized}-`));
    if (!book) throw new Error(`Lighter market not found for ${normalized}`);
    const helper = new MarketHelper(book.market_id, this.orderApi);
    await helper.initialize();
    const details = await this.orderApi.getOrderBookDetails({ market_id: book.market_id });
    const market = { helper, priceDecimals: details.price_decimals, quantityDecimals: details.size_decimals };
    this.markets.set(normalized, market);
    return market;
  }

  async getMarketPrice(asset: string) {
    const market = await this.market(asset);
    const price = market.helper.unitsToPrice(market.helper.lastPrice);
    if (!Number.isFinite(price) || price <= 0) throw new Error(`Lighter returned an invalid ${asset} price`);
    return { price, priceDecimals: market.priceDecimals, quantityDecimals: market.quantityDecimals };
  }

  async getPositionNotional(asset: string) {
    const account = await this.accountApi.getAccount({ by: "index", value: String(this.accountIndex) });
    const position = account.positions.find((candidate) => candidate.symbol.toUpperCase().startsWith(asset.toUpperCase()));
    if (!position) return 0;
    const value = Number(position.position_value);
    const sign = Number(position.sign) < 0 ? -1 : 1;
    if (!Number.isFinite(value)) throw new Error(`Lighter returned an invalid ${asset} position`);
    return value * sign;
  }

  async placeOrder(order: LighterOrder & { price: number }) {
    if (!this.signer) throw new Error("Lighter live trading requires an API private key");
    if (!Number.isSafeInteger(order.clientOrderIndex) || !order.clientOrderIndex || order.clientOrderIndex < 0) throw new Error("Lighter order requires a persisted client order index");
    const market = await this.market(order.asset);
    await this.signer.initialize();
    const config = market.helper.getConfig();
    const baseAmount = market.helper.amountToUnits(order.quantity);
    if (baseAmount <= 0 || market.helper.unitsToAmount(baseAmount) !== order.quantity || order.quantity < config.minOrderSize) {
      throw new Error(`Lighter quantity has invalid precision or is below the minimum for ${order.asset}`);
    }
    const priceUnits = market.helper.priceToUnits(order.price);
    if (priceUnits <= 0 || market.helper.unitsToPrice(priceUnits) !== order.price) {
      throw new Error(`Lighter price has invalid precision for ${order.asset}`);
    }
    if (order.leverage !== undefined) {
      const [, leverageHash, leverageError] = await this.signer.updateLeverage(config.index, 0, order.leverage);
      if (leverageError || !leverageHash) throw new Error(`Lighter leverage update rejected: ${leverageError ?? "missing transaction hash"}`);
    }
    const [result, hash, error] = await this.signer.createMarketOrder({
      marketIndex: config.index,
      clientOrderIndex: order.clientOrderIndex!,
      baseAmount,
      avgExecutionPrice: priceUnits,
      isAsk: order.side === "short",
      reduceOnly: order.reduceOnly ?? false,
    });
    if (error || !hash) throw new Error(`Lighter order rejected: ${error ?? "missing transaction hash"}`);
    const orderRecord = result as { order_index?: number; order_id?: string } | null;
    return { transactionHash: hash, orderId: orderRecord?.order_index ?? orderRecord?.order_id, order: result };
  }

  async getOrderStatus(asset: string, orderId: number) {
    const market = await this.market(asset);
    const orders = await this.orderApi.getAccountActiveOrders(this.accountIndex, market.helper.getConfig().index);
    return orders.find((order) => order.order_index === orderId || Number(order.order_id) === orderId) ?? null;
  }

  async cancelOrder(asset: string, orderId: number) {
    if (!this.signer) throw new Error("Lighter cancellation requires an API private key");
    const market = await this.market(asset);
    await this.signer.initialize();
    const [, hash, error] = await this.signer.cancelOrder({ marketIndex: market.helper.getConfig().index, orderIndex: orderId });
    if (error || !hash) throw new Error(`Lighter cancellation rejected: ${error ?? "missing transaction hash"}`);
    return { transactionHash: hash, orderId };
  }

  async close() {
    await this.signer?.close();
    await this.apiClient.close();
  }
}

export function createLighterClient(credentials: Record<string, unknown>) {
  return new SdkLighterClient({
    apiPrivateKey: typeof credentials.apiPrivateKey === "string" ? credentials.apiPrivateKey : undefined,
    apiKey: typeof credentials.apiKey === "string" ? credentials.apiKey : undefined,
    accountIndex: String(credentials.accountIndex ?? ""),
    apiIndex: String(credentials.apiIndex ?? ""),
  });
}

export function parseLighterOrder(node: WorkflowNodeLike, requireCredentials = true): LighterOrder {
  const metadata = node.data?.metadata ?? {}, credentials = node.credentials ?? {};
  const asset = String(metadata.asset ?? metadata.symbol ?? "").toUpperCase();
  const quantity = Number(metadata.quantity ?? metadata.qty);
  const side = String(metadata.type ?? metadata.side ?? "").toLowerCase();
  if (!assets.has(asset)) throw new Error(`Unsupported Lighter asset: ${asset || "missing"}`);
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Lighter quantity must be greater than zero");
  if (!["long", "short", "ask", "bid"].includes(side)) throw new Error("Lighter order side must be long/short");
  if (requireCredentials && (!credentials.apiKey || credentials.accountIndex === undefined || credentials.apiIndex === undefined)) throw new Error("Lighter credentials require apiKey, accountIndex, and apiIndex");
  const leverage = metadata.leverage === undefined ? undefined : Number(metadata.leverage);
  if (leverage !== undefined && (!Number.isFinite(leverage) || leverage <= 0)) throw new Error("Lighter leverage must be greater than zero");
  const clientOrderIndex = node.clientOrderIndex;
  if (clientOrderIndex !== undefined && (!Number.isSafeInteger(clientOrderIndex) || clientOrderIndex <= 0)) throw new Error("Lighter client order index must be a positive safe integer");
  if (requireCredentials && clientOrderIndex === undefined) throw new Error("Live Lighter orders require a persisted client order index");
  return { asset: asset as LighterOrder["asset"], quantity, side: side === "bid" ? "long" : side === "ask" ? "short" : side as "long" | "short", price: metadata.price === undefined ? undefined : Number(metadata.price), clientOrderIndex, leverage, reduceOnly: metadata.reduceOnly === true, apiKey: String(credentials.apiKey), accountIndex: credentials.accountIndex as string | number, apiIndex: credentials.apiIndex as string | number };
}

async function reserveAccountOrderSlot(accountIndex: string | number) {
  const maxOrders = Number(process.env.MAX_ORDERS_PER_MINUTE);
  const now = Date.now();
  const windowStart = new Date(Math.floor(now / 60_000) * 60_000);
  const key = `lighter-order:${process.env.LIGHTER_NETWORK ?? "mainnet"}:${accountIndex}`;
  const limit = await RequestLimitModel.findOneAndUpdate(
    { key, windowStart },
    { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date(windowStart.getTime() + 24 * 60 * 60_000) } },
    { upsert: true, returnDocument: "after" },
  ).select("count").lean();
  if (!limit || limit.count > maxOrders) throw new Error("Account order-frequency limit reached");
}

export async function executeLighter(node: WorkflowNodeLike, client?: LighterClient, beforeSubmit: () => Promise<void> = async () => {}, isRuntimeStopped: () => Promise<boolean> = async () => {
  const injected = (globalThis as typeof globalThis & { RUNTIME_KILL_SWITCH_READER?: () => Promise<boolean> }).RUNTIME_KILL_SWITCH_READER;
  if (injected) return injected();
  const control = await RuntimeControlModel.findById("trading").select("killSwitch").lean();
  return control?.killSwitch === true;
}, reserveOrderSlot: (accountIndex: string | number) => Promise<void> = reserveAccountOrderSlot) {
  const paper = process.env.TRADING_MODE !== "live";
  const checkKillSwitch = async () => {
    if (process.env.TRADING_KILL_SWITCH === "true") throw new Error("Trading kill switch is enabled");
    if (await isRuntimeStopped()) throw new Error("Trading kill switch is enabled");
  };
  const order = parseLighterOrder(node, !paper);
  if (paper) {
    const referencePrice = paperReferencePrice(order.asset);
    const risk = validateTradeRisk({ ...order, price: order.price }, referencePrice);
    await checkKillSwitch();
    await beforeSubmit();
    if (risk.mode !== "paper") throw new Error("Paper mode changed during execution");
    return { mode: "paper", priceSource: "fixed-demo-reference", order: { asset: order.asset, quantity: order.quantity, side: order.side, referencePrice, requestedPrice: order.price, leverage: order.leverage, reduceOnly: order.reduceOnly } };
  }
  const injectedClient = client ?? (globalThis as typeof globalThis & { LIGHTER_CLIENT?: LighterClient }).LIGHTER_CLIENT;
  const exchange = injectedClient ?? createLighterClient(node.credentials ?? {});
  if (!exchange) throw new Error("No Lighter client configured (inject one or set globalThis.LIGHTER_CLIENT)");
  try {
    const market = await exchange.getMarketPrice(order.asset);
    if (!Number.isFinite(market.price) || market.price <= 0) throw new Error("Lighter returned an invalid market price");
    const round = (value: number, decimals: number) => Number(value.toFixed(decimals));
    const quantity = round(order.quantity, market.quantityDecimals ?? 4);
    const price = round(order.price ?? market.price, market.priceDecimals ?? 2);
    if (quantity !== order.quantity) throw new Error("Lighter quantity has invalid precision");
    if (order.price !== undefined && price !== order.price) throw new Error("Lighter price has invalid precision");
    const executableOrder = { ...order, quantity, price };
    // Validate slippage only against a user-specified limit. The rounded market
    // execution price is an exchange encoding detail, not a user price bound.
    const maxPositionNotional = Number(process.env.MAX_POSITION_NOTIONAL ?? 0);
    const currentPositionNotional = maxPositionNotional > 0 && exchange.getPositionNotional
      ? await exchange.getPositionNotional(order.asset)
      : undefined;
    const risk = validateTradeRisk({ ...executableOrder, price: order.price }, market.price, currentPositionNotional);
    await checkKillSwitch();
    await reserveOrderSlot(order.accountIndex!);
    await checkKillSwitch();
    await beforeSubmit();
    if (risk.mode !== "live") throw new Error("Live mode changed during execution");
    return await exchange.placeOrder(executableOrder);
  } finally {
    if (!injectedClient) await exchange.close?.();
  }
}
