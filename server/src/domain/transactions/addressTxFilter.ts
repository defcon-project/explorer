import type { FilterQuery } from 'mongoose';
import { z } from 'zod';
import { ADDRESS_TX_INDEX, transferCandidateFilter, type TransactionDocument } from '../../models/Transaction';

/**
 * Which transactions of an address a list shows: one kind of them, and those of some days.
 *
 * Every transaction of an address is of exactly one kind, the one its label on the address page says
 * (classifyTransaction in client/src/components/flow/flowModel.ts). Only a masternode's own transaction
 * goes by a name of its own there; here it is received or sent like any other.
 * - `reward`: a block reward that pays the address (coinbase);
 * - `stake`: a stake the address put coins into, or that pays it. It opens with an output whose script
 *   is empty, which no other transaction does (transferCandidateFilter in models/Transaction.ts);
 * - `received`: any other transaction that the address put nothing into, or gained by;
 * - `sent`: any other transaction that spent coins of the address, also when it sent them to itself.
 */
const kindSchema = z.enum(['received', 'sent', 'stake', 'reward'], {
  errorMap: () => ({ message: 'kind must be received, sent, stake or reward' }),
});

const DAY_SECONDS = 86_400;
const DAY_MESSAGE = 'from and to must be days, such as 2026-12-31';

/** A calendar day, read as the Unix time of its first second in UTC. */
const utcDaySchema = z.string({ invalid_type_error: DAY_MESSAGE }).transform((day, ctx) => {
  const time = /^\d{4}-\d{2}-\d{2}$/.test(day) ? Date.parse(`${day}T00:00:00Z`) : Number.NaN;
  // A day the calendar does not have, such as February 30, would otherwise count as a day in March.
  if (Number.isNaN(time) || !new Date(time).toISOString().startsWith(day)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: DAY_MESSAGE });
    return z.NEVER;
  }
  return time / 1000;
});

const orMissing = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === '' ? undefined : value), schema.optional());

/** The query parameters `kind`, `from` and `to`; both days belong to the period. */
export const addressTxFilterSchema = z
  .object({ kind: orMissing(kindSchema), from: orMissing(utcDaySchema), to: orMissing(utcDaySchema) })
  .refine(({ from, to }) => from === undefined || to === undefined || from <= to, { message: 'from must not be after to' });

export type AddressTxFilter = z.infer<typeof addressTxFilterSchema>;
export type AddressTxKind = z.infer<typeof kindSchema>;

const sumOf = (list: '$vin' | '$vout', isOwn: Record<string, unknown>) => ({
  $sum: { $map: { input: { $filter: { input: list, as: 'item', cond: isOwn } }, as: 'item', in: '$$item.valueSat' } },
});

function kindConditions(address: string, kind: AddressTxKind): FilterQuery<TransactionDocument> {
  if (kind === 'reward') return { isCoinbase: true };
  if (kind === 'stake') return { isCoinbase: { $ne: true }, 'vout.0.scriptPubKey.hex': { $not: { $gt: '' } } };

  const own = { $literal: address };
  const putIn = sumOf('$vin', { $eq: ['$$item.address', own] });
  const gotBack = sumOf('$vout', { $in: [own, { $ifNull: ['$$item.scriptPubKey.addresses', []] }] });
  const gained = { $expr: { $gt: [gotBack, putIn] } };
  return kind === 'sent'
    ? { ...transferCandidateFilter(), 'vin.address': address, $nor: [gained] }
    : { ...transferCandidateFilter(), $or: [{ 'vin.address': { $ne: address } }, gained] };
}

/** What a query for the transactions of `address` has to ask besides the address; null when nothing. */
export function addressTxConditions(address: string, { kind, from, to }: AddressTxFilter): FilterQuery<TransactionDocument> | null {
  if (kind === undefined && from === undefined && to === undefined) return null;
  const blocktime = { ...(from !== undefined && { $gte: from }), ...(to !== undefined && { $lt: to + DAY_SECONDS }) };
  return {
    ...(kind !== undefined && kindConditions(address, kind)),
    ...(Object.keys(blocktime).length > 0 && { blocktime }),
  };
}

/**
 * The query for the transactions of `address` that the filter keeps, and how to run it. `indexed` is
 * false for transactions that were stored before their addresses were listed on them; those are looked
 * for by their inputs and outputs.
 */
export function addressTxQuery(address: string, filter: AddressTxFilter, indexed: boolean): { query: FilterQuery<TransactionDocument>; options: { hint?: string } } {
  const own = indexed
    ? { involvedAddresses: address }
    : { $or: [{ 'vin.address': address }, { 'vout.scriptPubKey.addresses': address }] };
  const conditions = addressTxConditions(address, filter);
  // Stakes, rewards and days are looked for among the transactions of the address. Without the hint
  // MongoDB would try every other index on them first. What it received and sent has an index of its own.
  const hinted = indexed && conditions && filter.kind !== 'received' && filter.kind !== 'sent';
  return { query: conditions ? { $and: [own, conditions] } : own, options: hinted ? { hint: ADDRESS_TX_INDEX } : {} };
}

/** The kind of a transaction that has been read, by the same rule; the amounts are the address's own. */
export function addressTxKind(
  tx: { isCoinbase?: boolean; vout?: Array<{ scriptPubKey?: { hex?: string } | null } | null> | null },
  { spent, putIn, gotBack }: { spent: boolean; putIn: bigint; gotBack: bigint }
): AddressTxKind {
  if (tx.isCoinbase === true) return 'reward';
  if (!tx.vout?.[0]?.scriptPubKey?.hex) return 'stake';
  return !spent || gotBack > putIn ? 'received' : 'sent';
}
