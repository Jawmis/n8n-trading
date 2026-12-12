import type { WorkflowNodeLike } from "../execute";
import { executeLighter } from "./lighter";
import { executePaperTrade, type PaperExecutionContext } from "./paper-trade";
export type ActionExecutor = (node: WorkflowNodeLike, beforeSubmit?: () => Promise<void>, context?: PaperExecutionContext) => Promise<unknown>;
const handlers: Record<string, ActionExecutor> = {
  lighter: (node, beforeSubmit, context) => executePaperTrade(node, beforeSubmit, context),
};
export async function dispatchAction(node: WorkflowNodeLike, beforeSubmit?: () => Promise<void>, context?: PaperExecutionContext) {
  const type = String(node.type ?? node.data?.metadata?.type ?? "").toLowerCase();
  const handler = handlers[type];
  if (!handler) throw new Error(`Unsupported action node type: ${type || "unknown"}`);
  return handler(node, beforeSubmit, context);
}
export { executeLighter } from "./lighter";
