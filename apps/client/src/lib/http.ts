import axios from "axios";

const BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:3000";
const TOKEN_KEY = "auth_token";

if (typeof localStorage !== "undefined") localStorage.removeItem(TOKEN_KEY);

// Return types
export type IdResponse = { id: string };
export type SigninResponse = { id: string; token: string };
export type Credential = { _id: string; provider: string; createdAt?: string; updatedAt?: string; revokedAt?: string };
type PaginatedItems<T> = { items: T[]; page: number; pageSize: number; total: number; totalPages: number };

async function fetchAllPages<T>(path: string): Promise<T[]> {
  const first = await api.get<PaginatedItems<T>>(path, { params: { page: 1, pageSize: 100 } });
  const pages = await Promise.all(Array.from({ length: Math.max(0, first.data.totalPages - 1) }, (_, index) =>
    api.get<PaginatedItems<T>>(path, { params: { page: index + 2, pageSize: 100 } }),
  ));
  return [ ...first.data.items, ...pages.flatMap((page) => page.data.items) ];
}

export type WorkflowNode = {
  nodeId: string;
  data: { kind: "ACTION" | "TRIGGER"; metadata: unknown };
  credentialId?: string;
  id: string;
  position: { x: number; y: number };
  type: string;
};

export type WorkflowEdge = {
  id: string;
  source: string;
  target: string;
};

export type Workflow = {
  revision: number;
  state: "draft" | "published";
  published?: { revision: number; nodes?: WorkflowNode[]; edges?: WorkflowEdge[] };
  role: "owner" | "editor" | "viewer";
  members: Array<{ userId: string; role: "editor" | "viewer" }>;
  _id: string;
  userId: string;
  name: string;
  enabled: boolean;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
};

export function setAuthToken(token: string | null) {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export function getAuthToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

const api = axios.create({ baseURL: BASE_URL, timeout: 12000 });

api.interceptors.request.use((config) => {
  const token = getAuthToken();
  if (token) {
    config.headers = config.headers ?? {};
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  (error: unknown) => {
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      setAuthToken(null);
      if (window.location.pathname !== "/auth") window.location.assign("/auth");
    }
    return Promise.reject(error);
  },
);

// Keep ambiguous commands stable across retries and page refreshes.
async function paperCommand<T>(path: string, body: unknown): Promise<T> {
  const fingerprint = JSON.stringify([getAuthToken(), path, body]);
  const storageKey = `paper-command:${fingerprint}`;
  const requestId = sessionStorage.getItem(storageKey) ?? crypto.randomUUID();
  sessionStorage.setItem(storageKey, requestId);
  try {
    const response = await api.post<T>(path, body, { headers: { 'Idempotency-Key': requestId } });
    sessionStorage.removeItem(storageKey);
    window.dispatchEvent(new Event('paper-state-changed'));
    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response && [400, 401, 403, 404, 422].includes(error.response.status)) sessionStorage.removeItem(storageKey);
    throw error;
  }
}
export async function apiPauseEntries() { await api.post('/paper/entries/pause'); window.dispatchEvent(new Event('paper-state-changed')); }
export async function apiRecheckEntries(resume = false) { const result = await api.post('/paper/entries/recheck', { resume }); window.dispatchEvent(new Event('paper-state-changed')); return result.data; }
export async function apiPauseAsset(asset: string) { await api.post('/paper/asset/pause', { asset }); }

// Route-specific helpers (one per backend route)
export async function apiSignup(body: { username: string; password: string; invitationCode: string }): Promise<IdResponse> {
  const res = await api.post<IdResponse>("/signup", body);
  return res.data;
}

export async function apiSignin(body: { username: string; password: string }): Promise<SigninResponse> {
  const res = await api.post<SigninResponse>("/signin", body);
  setAuthToken(res.data.token);
  return res.data;
}

export async function apiSignout(): Promise<void> {
  try {
    await api.post("/signout");
  } finally {
    setAuthToken(null);
  }
}

export async function apiCreateCredential(provider: string, secret: Record<string, unknown>): Promise<{ id: string; provider: string }> {
  const res = await api.post<{ id: string; provider: string }>("/credentials", { provider, secret });
  return res.data;
}

export async function apiListCredentials(): Promise<Credential[]> {
  return fetchAllPages<Credential>("/credentials");
}

export async function apiRotateCredential(credentialId: string, provider: string, secret: Record<string, unknown>): Promise<{ id: string; provider: string }> {
  const res = await api.put<{ id: string; provider: string }>(`/credentials/${credentialId}`, { provider, secret });
  return res.data;
}

export async function apiDeleteCredential(credentialId: string): Promise<void> {
  await api.delete(`/credentials/${credentialId}`);
}

export async function apiTestCredential(credentialId: string): Promise<{ ok: boolean }> {
  const res = await api.post<{ ok: boolean }>(`/credentials/${credentialId}/test`);
  return res.data;
}

export async function apiRevokeCredential(credentialId: string): Promise<{ id: string; revokedAt: string }> {
  const res = await api.post<{ id: string; revokedAt: string }>(`/credentials/${credentialId}/revoke`);
  return res.data;
}

export async function apiCreateWorkflow(body: { name?: string; enabled?: boolean; nodes: WorkflowNode[]; edges: WorkflowEdge[] }): Promise<IdResponse> {
  const res = await api.post<IdResponse>("/workflow", body);
  return res.data;
}

export async function apiUpdateWorkflow(workflowId: string, body: { revision: number; name?: string; enabled?: boolean; nodes: WorkflowNode[]; edges: WorkflowEdge[] }): Promise<IdResponse & { revision: number; state: "draft" }> {
  const res = await api.put<IdResponse & { revision: number; state: "draft" }>(`/workflow/${workflowId}`, body);
  return res.data;
}

export async function apiDuplicateWorkflow(workflowId: string): Promise<IdResponse> {
  const res = await api.post<IdResponse>(`/workflow/${workflowId}/duplicate`);
  return res.data;
}

export async function apiDeleteWorkflow(workflowId: string): Promise<void> {
  await api.delete(`/workflow/${workflowId}`);
}

export async function apiExecuteWorkflow(workflowId: string): Promise<{ id: string; message: string }> {
  const res = await api.post<{ id: string; message: string }>(`/workflow/${workflowId}/execute`);
  return res.data;
}

export async function apiGetWorkflow(workflowId: string): Promise<Workflow> {
  const res = await api.get<Workflow>(`/workflow/${workflowId}`);
  return res.data;
}

export type MarketInterval = 1 | 5 | 15 | 30 | 60 | 240 | 1440 | 10080 | 21600;
export type MarketCandle = { time: number; open: number; high: number; low: number; close: number; volume: number; count: number };
export type MarketCandles = {
  asset: string;
  interval: MarketInterval;
  candles: MarketCandle[];
  capturedAt: string;
  stale: boolean;
  lastError: string | null;
  marketStatus: string;
  quoteCapturedAt: string | null;
  currentPrice: number | null;
  quoteFresh: boolean;
  feedError: string | null;
};
export async function apiGetMarketCandles(asset: string, interval: MarketInterval): Promise<MarketCandles> {
  const res = await api.get<MarketCandles>('/market/candles', { params: { asset, interval } });
  return res.data;
}

export type WorkflowPaperFill = { _id: string; side: 'long' | 'short'; quantityAtoms: string; fillPriceMicros: string; createdAt: string; result?: Record<string, unknown> };
export async function apiListWorkflowPaperFills(workflowId: string, asset: string): Promise<WorkflowPaperFill[]> {
  const res = await api.get<WorkflowPaperFill[]>(`/workflow/${workflowId}/paper-events`, { params: { asset } });
  return res.data;
}

export type PaperLimitOrder = {
  id: string; workflowId: string; asset: string; side: 'long' | 'short'; quantity: string;
  limitPrice: string; reduceOnly: boolean; status: 'open' | 'filling' | 'filled' | 'cancelled' | 'rejected';
  createdAt: string; completedAt: string | null; rejectReason: string | null;
  result: Record<string, unknown> | null;
};
export async function apiListPaperLimitOrders(workflowId: string): Promise<PaperLimitOrder[]> {
  const res = await api.get<PaperLimitOrder[]>(`/workflow/${workflowId}/paper-limit-orders`);
  return res.data;
}
export async function apiPlacePaperLimitOrder(workflowId: string, order: { asset: string; side: 'long' | 'short'; quantity: string; limitPrice: string; reduceOnly: boolean }): Promise<PaperLimitOrder> {
  return paperCommand<PaperLimitOrder>(`/workflow/${workflowId}/paper-limit-orders`, order);
}
export async function apiCancelPaperLimitOrder(workflowId: string, orderId: string): Promise<PaperLimitOrder> {
  return paperCommand<PaperLimitOrder>(`/workflow/${workflowId}/paper-limit-orders/${orderId}/cancel`, {});
}

export async function apiListWorkflows(): Promise<Workflow[]> {
  return fetchAllPages<Workflow>("/workflows");
}

export type ExecutionStatus = "pending" | "running" | "success" | "failure" | "cancelled";
export type WorkflowExecution = { _id?: string; id?: string; workflowRevision?: number; status?: ExecutionStatus; cancelRequestedAt?: string; startTime?: string; endTime?: string; error?: string; results?: Array<{ nodeId: string; clientOrderIndex?: number; result?: unknown; status?: string; error?: string; reconciliation?: { outcome: 'accepted' | 'rejected' | 'not_found'; note?: string; at: string } }> };
export type WorkflowAuditEvent = { _id: string; action: string; metadata?: Record<string, unknown>; createdAt: string };
export type PaginatedExecutions = { items: WorkflowExecution[]; page: number; pageSize: number; total: number; totalPages: number };

export async function apiListExecutions(workflowId: string, page = 1, pageSize = 25, status?: ExecutionStatus): Promise<PaginatedExecutions> {
  const res = await api.get<PaginatedExecutions>(`/workflow/executions/${workflowId}`, { params: { page, pageSize, ...(status ? { status } : {}) } });
  return res.data;
}

export async function apiListWorkflowAudit(workflowId: string): Promise<WorkflowAuditEvent[]> {
  const res = await api.get<WorkflowAuditEvent[]>(`/workflow/${workflowId}/audit`);
  return res.data;
}

export async function apiCancelExecution(executionId: string): Promise<void> {
  await api.post(`/workflow/executions/${executionId}/cancel`);
}

export async function apiRetryExecution(executionId: string): Promise<IdResponse> {
  const res = await api.post<IdResponse>(`/workflow/executions/${executionId}/retry`);
  return res.data;
}

export async function apiReconcileExecution(executionId: string, body: { clientOrderIndex: number; outcome: 'accepted' | 'rejected' | 'not_found'; note?: string }): Promise<void> {
  await api.post(`/workflow/executions/${executionId}/reconcile`, body);
}

export async function apiListNodes(): Promise<unknown[]> {
  const res = await api.get<unknown[]>("/nodes");
  return res.data;
}
export type TradingStatus = { mode: 'paper'; priceSource: 'kraken-spot'; killSwitch: boolean; ready: boolean; marketData?: { status: string; capturedAt: string | null } };
export async function apiTradingStatus(): Promise<TradingStatus> {
  const res = await api.get<TradingStatus>('/trading/status');
  return res.data;
}

export type PaperPortfolio = {
  account: {
    cycleId: string;
    entriesPaused?: boolean;
    pauseReason?: string | null;
    reconciliationErrors?: string[];
    seedBalance: string;
    cash: string;
    reservedBuyingPower: string;
    availableBuyingPower: string;
    totalEquity: string | null;
    realizedPnl: string;
    unrealizedPnl: string | null;
    feesPaid: string;
    marksFresh: boolean;
  };
  positions: Array<{
    asset: string;
    side: 'long' | 'short';
    quantity: string;
    averageEntryPrice: string;
    markPrice: string | null;
    estimatedClosePrice: string | null;
    unrealizedPnl: string | null;
    markCapturedAt: string | null;
    markStatus: 'fresh' | 'stale';
  }>;
  ledger: Array<Record<string, unknown> & { _id: string; kind: 'fill' | 'forced-close' | 'reset'; createdAt: string; result?: Record<string, unknown> }>;
  archivedCycles: Array<{ cycleId: string; archivedAt: string; seedBalance: string; endingCash: string; realizedPnl: string; feesPaid: string; openPositions: number }>;
  assumptions: { source: string; feeBps: number; extraSlippageBps: number; maxQuoteAgeMs: number };
  marketData: { source: string; status: string; capturedAt: string | null; lastError: string | null; quoteCount: number; maxQuoteAgeMs: number };
};

export async function apiGetPaperPortfolio(): Promise<PaperPortfolio> {
  const res = await api.get<PaperPortfolio>('/paper/portfolio');
  return res.data;
}

export async function apiClosePaperPosition(workflowId: string, body: { asset: string; side: 'long' | 'short'; quantity: string }): Promise<Record<string, unknown>> {
  return paperCommand<Record<string, unknown>>(`/workflow/${workflowId}/paper-position/close`, body);
}
export type PaperPositionStop = { id: string; workflowId: string; asset: string; side: 'long' | 'short'; stopPrice: string; quantity: string; status: 'active' | 'triggering'; triggeredAt: string | null };
export async function apiListPaperPositionStops(workflowId: string, asset: string): Promise<PaperPositionStop[]> {
  const res = await api.get<PaperPositionStop[]>(`/workflow/${workflowId}/paper-position/stops`, { params: { asset } });
  return res.data;
}
export async function apiSetPaperPositionStop(workflowId: string, body: { asset: string; side: 'long' | 'short'; stopPrice: string }): Promise<PaperPositionStop> {
  const res = await api.put<PaperPositionStop>(`/workflow/${workflowId}/paper-position/stops`, body);
  return res.data;
}
export async function apiDeletePaperPositionStop(workflowId: string, body: { asset: string; side: 'long' | 'short' }): Promise<void> {
  await api.delete(`/workflow/${workflowId}/paper-position/stops`, { data: body });
}

export async function apiResetPaperPortfolio(): Promise<void> {
  await api.post('/paper/portfolio/reset', { confirm: true });
}

export function apiError(error: unknown, fallback: string) {
  return axios.isAxiosError(error) && typeof error.response?.data?.message === "string" ? error.response.data.message : fallback;
}

export async function apiPublishWorkflow(workflowId: string, revision: number) {
  const res = await api.post<{ revision: number; state: "published"; published: { revision: number } }>(`/workflow/${workflowId}/publish`, { revision });
  return res.data;
}

export async function apiShareWorkflow(workflowId: string, username: string, role: "viewer" | "editor" | "remove") {
  const res = await api.put<{ revision: number; members: Workflow["members"] }>(`/workflow/${workflowId}/members`, { username, role });
  return res.data;
}

export async function apiSetWorkflowEnabled(workflowId: string, revision: number, enabled: boolean) {
  const res = await api.put<{ revision: number; enabled: boolean }>(`/workflow/${workflowId}/enabled`, { revision, enabled });
  return res.data;
}
