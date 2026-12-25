import { z } from 'zod';
import type { MasternodePaymentEntryContract } from '@defcon/shared/dist/contracts';

/**
 * The order in which DeFCoN Core v23.1.1 pays masternodes, rebuilt from `protx list registered`.
 *
 * Core pays one masternode per block: of those not banned, the one whose last payment is the lowest
 * block (`CompareByLastPaid`, `src/evo/deterministicmns.cpp`). A node that came back from a PoSe ban
 * counts from its return when that is later, and one that was never paid from its registration.
 * Paid nodes go to the end, so the whole round is known in advance as long as the list does not
 * change: a ban ahead of a node brings it one block forward, and a new node, or one back from a PoSe
 * ban, joins at the end. One back from a service ban or a suspended reward (neither is in force on
 * mainnet) keeps its old last payment, so it comes before the others.
 */

/** What the order needs to know of one registration; null where the node's answer did not say it. */
export interface Registration {
  proTxHash: string;
  type: string | null;
  registeredHeight: number | null;
  /** 0: never paid. */
  lastPaidHeight: number | null;
  /** -1: never came back from a PoSe ban. */
  revivedHeight: number | null;
  banned: boolean | null;
  suspended: boolean;
}

export type PaymentPlace = Omit<MasternodePaymentEntryContract, 'lastPaidAt'>;

export interface PaymentQueue {
  /** How many masternodes are in line; null while the order cannot be told. */
  queueLength: number | null;
  entries: PaymentPlace[];
}

/** The type that gets one block per round. The other types Core knows have rules of their own, and none can be registered today. */
const ONE_BLOCK_TYPE = 'Regular';

const unknownWhenUnread = <T extends z.ZodTypeAny>(schema: T) => schema.nullable().catch(null);
const heightOrMinusOne = z.number().int().min(-1);
const registrationSchema = z.object({
  proTxHash: z.string().regex(/^[0-9a-fA-F]{64}$/).transform((hash) => hash.toLowerCase()),
  type: unknownWhenUnread(z.string().min(1)),
  state: z.object({
    registeredHeight: unknownWhenUnread(z.number().int().nonnegative()),
    lastPaidHeight: unknownWhenUnread(z.number().int().nonnegative()),
    PoSeRevivedHeight: unknownWhenUnread(heightOrMinusOne),
    PoSeBanHeight: unknownWhenUnread(heightOrMinusOne),
    // Service bans and suspended rewards came with v23; a node that does not list them has none.
    dslBanHeight: unknownWhenUnread(heightOrMinusOne.default(-1)),
    rewardSuspended: z.boolean().default(false),
  }),
});
const registrationsSchema = z.array(registrationSchema).min(1);

function isBanned(poseBanHeight: number | null, dslBanHeight: number | null): boolean | null {
  if ((poseBanHeight ?? -1) !== -1 || (dslBanHeight ?? -1) !== -1) return true;
  return poseBanHeight == null || dslBanHeight == null ? null : false;
}

/** Reads the answer of `protx list registered`; throws when it is not a list of registrations. */
export function parseRegistrations(payload: unknown): Registration[] {
  const registrations = registrationsSchema.parse(payload).map(({ proTxHash, type, state }): Registration => ({
    proTxHash,
    type,
    registeredHeight: state.registeredHeight,
    lastPaidHeight: state.lastPaidHeight,
    revivedHeight: state.PoSeRevivedHeight,
    banned: isBanned(state.PoSeBanHeight, state.dslBanHeight),
    suspended: state.rewardSuspended,
  }));
  if (new Set(registrations.map((node) => node.proTxHash)).size !== registrations.length) {
    throw new Error('The masternode list names a registration twice');
  }
  return registrations;
}

/** The block a node's waiting counts from; null when it cannot be told. */
function waitingSince(node: Registration): number | null {
  if (node.type !== ONE_BLOCK_TYPE || node.lastPaidHeight == null || node.revivedHeight == null) return null;
  if (node.revivedHeight > node.lastPaidHeight) return node.revivedHeight;
  return node.lastPaidHeight === 0 ? node.registeredHeight : node.lastPaidHeight;
}

/** Core compares hashes as it stores them, byte by byte from the end of the printed form. */
function storedBytes(hash: string): string {
  return (hash.match(/../g) ?? []).reverse().join('');
}

/** Whether the node takes a place in line, or null when that is not known. */
function isInLine(node: Registration): boolean | null {
  if (node.banned) return false;
  return node.banned == null ? null : !node.suspended;
}

/**
 * Every registration with the block that will pay it, from the list as it was at `height`. The
 * first in line is paid in the next block. One node that cannot be placed could stand anywhere
 * before the others, so then nobody gets a place: a wrong block would be worse than none.
 */
export function buildPaymentQueue(registrations: readonly Registration[], height: number): PaymentQueue {
  const candidates = registrations
    .filter((node) => isInLine(node) !== false)
    .map((node) => ({ node, since: isInLine(node) == null ? null : waitingSince(node), bytes: storedBytes(node.proTxHash) }));
  const known = candidates.every((candidate) => candidate.since != null);
  const places = new Map<string, number>();
  if (known) {
    candidates.sort((a, b) => a.since! - b.since! || (a.bytes < b.bytes ? -1 : 1));
    candidates.forEach(({ node }, index) => places.set(node.proTxHash, height + 1 + index));
  }

  const stateOf = (node: Registration): PaymentPlace['state'] => {
    if (node.banned) return 'banned';
    if (node.banned === false && node.suspended) return 'suspended';
    return known ? 'queued' : 'unknown';
  };
  return {
    queueLength: known ? candidates.length : null,
    entries: registrations.map((node) => ({
      proTxHash: node.proTxHash,
      state: stateOf(node),
      lastPaidHeight: node.lastPaidHeight,
      nextHeight: places.get(node.proTxHash) ?? null,
    })),
  };
}
