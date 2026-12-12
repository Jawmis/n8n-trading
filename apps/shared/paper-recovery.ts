import mongoose from 'mongoose';
import { WorkflowModel } from 'db/client';
import { PaperAccountModel, PaperLedgerModel, PaperLimitOrderModel, ensurePaperAccount, type PaperAccountRecord } from './paper-portfolio';
import { paperEvent } from './reliability-models';
import { cancelPaperLimitOrder } from './paper-limit-orders';

// Run inside one snapshot transaction so concurrent fills cannot create false mismatches.
export async function reconcileAccount(userId: string, resume = false) {
  await ensurePaperAccount(userId);
  const session = await mongoose.startSession();
  let errors: string[] = [];
  try {
    await session.withTransaction(async () => {
      errors = [];
      const account = await PaperAccountModel.findOne({ userId }).session(session).lean() as unknown as PaperAccountRecord;
      const ledger = await PaperLedgerModel.find({ userId, cycleId: account.cycleId, kind: { $ne: 'reset' } }).session(session).lean();
      const orders = await PaperLimitOrderModel.find({ userId, cycleId: account.cycleId, status: { $in: ['open', 'filling'] } }).session(session).lean();
      let realized = 0n, fees = 0n;
      const quantities = new Map<string, bigint>();
      const reserves = new Map<string, bigint>();
      for (const event of ledger) {
        realized += BigInt(event.realizedPnlMicros); fees += BigInt(event.feeMicros);
        const closing = event.kind === 'forced-close' || event.result?.effect === 'reduce-only';
        const side = event.side;
        // Forced-close records identify the position side directly.
        const key = `${event.asset}:${event.kind === 'forced-close' ? 'short' : side}`;
        quantities.set(key, (quantities.get(key) ?? 0n) + BigInt(event.quantityAtoms ?? '0') * (closing ? -1n : 1n));
        reserves.set(key, (reserves.get(key) ?? 0n) + BigInt(event.reserveDeltaMicros));
      }
      if (BigInt(account.realizedPnlMicros) !== realized) errors.push('Realized P/L differs from ledger');
      if (BigInt(account.feesPaidMicros) !== fees) errors.push('Fees differ from ledger');
      if (BigInt(account.cashMicros) !== BigInt(account.seedMicros) + realized - fees) errors.push('Cash differs from ledger');
      const reserved = orders.reduce((sum, order) => sum + BigInt(order.reservedMicros), 0n);
      if (reserved !== BigInt(account.pendingOrderReservedMicros ?? '0')) errors.push('Order reservations differ from open orders');
      for (const position of account.positions) {
        const key = `${position.asset}:${position.side}`;
        if (BigInt(position.quantityAtoms) <= 0n || BigInt(position.entryNotionalMicros) !== BigInt(position.reservedMicros)) errors.push(`Position ${key} has invalid quantity or cost basis`);
        if (quantities.get(key) !== BigInt(position.quantityAtoms) || reserves.get(key) !== BigInt(position.reservedMicros)) errors.push(`Position ${key} differs from ledger`);
        quantities.delete(key); reserves.delete(key);
      }
      if ([...quantities.values(), ...reserves.values()].some((value) => value !== 0n)) errors.push('Ledger contains an unmatched position');
      await PaperAccountModel.updateOne({ _id: account._id, version: account.version }, {
        $set: { reconciliationErrors: errors, ...(errors.length ? { entriesPaused: true, pauseReason: 'Account reconciliation failed' } : resume ? { entriesPaused: false, pauseReason: '' } : {}) },
        $inc: { version: 1 },
      }, { session });
      await paperEvent(account.userId, 'recovery', { errors }, session);
    });
  } catch (error) {
    errors = [`Reconciliation could not complete: ${error instanceof Error ? error.message : String(error)}`];
    await PaperAccountModel.updateOne({ userId }, { $set: { entriesPaused: true, pauseReason: 'Account reconciliation failed', reconciliationErrors: errors }, $inc: { version: 1 } });
  } finally { await session.endSession(); }
  if (errors.length) await pauseEntries(userId, 'Account reconciliation failed');
  return { ok: errors.length === 0, errors };
}

export async function pauseEntries(userId: string, reason: string) {
  await ensurePaperAccount(userId);
  const session = await mongoose.startSession();
  try { await session.withTransaction(async () => {
    await PaperAccountModel.updateOne({ userId }, { $set: { entriesPaused: true, pauseReason: reason }, $inc: { version: 1 } }, { session });
    await paperEvent(userId, 'recovery', { reason }, session);
  }); } finally { await session.endSession(); }
  const orders = await PaperLimitOrderModel.find({ userId, reduceOnly: false, status: 'open' }).lean();
  for (const order of orders) await cancelPaperLimitOrder(userId, String(order._id));
  await paperEvent(userId, 'recovery', { reason });
}

export async function pauseAssetEntries(userId: string, asset: string) {
  // Pauses and fills contend on workflow documents; the fill transaction checks enabled.
  const workflows = await WorkflowModel.find({ userId }).lean();
  const ids = workflows.filter((workflow) => [workflow.nodes, workflow.published?.nodes].some((nodes: any) => nodes?.some((node: any) => node.type === 'lighter' && node.data?.metadata?.symbol === asset && node.data?.metadata?.reduceOnly !== true))).map((workflow) => workflow._id);
  await WorkflowModel.updateMany({ _id: { $in: ids } }, { $set: { enabled: false } });
  const orders = await PaperLimitOrderModel.find({ userId, asset, reduceOnly: false, status: 'open' }).lean();
  for (const order of orders) await cancelPaperLimitOrder(userId, String(order._id));
  await paperEvent(userId, 'recovery', { asset, pausedWorkflows: ids.length });
}
