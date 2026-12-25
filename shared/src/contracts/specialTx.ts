import { z } from 'zod';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const height = z.number().int().nonnegative();
const address = z.string().min(1);
/** "IP:port"; null when the transaction names none. */
const service = z.string().min(1).nullable();

/**
 * What a special transaction did, as `GET /api/tx/{txid}` gives it in `special`: the public fields a
 * page shows, taken from the payload DeFCoN Core gives with the transaction. `proTxHash` is the
 * masternode it is about. A transaction of another type has no `special`.
 */
export const specialTxSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('register'),
    proTxHash: hash,
    service,
    /** The output that holds the masternode's coins; it can be one of this very transaction. */
    collateral: z.object({ txid: hash, vout: z.number().int().nonnegative() }),
    /** Absent from what was stored before the explorer kept it. */
    operatorKey: z.string().min(1).optional(),
    ownerAddress: address,
    votingAddress: address,
    payoutAddress: address.nullable(),
    /** Percent of each payout that goes to the operator. */
    operatorReward: z.number().min(0).max(100),
  }),
  z.object({
    kind: z.literal('update-service'),
    proTxHash: hash,
    service,
    /** Where the operator's part of the payouts goes; null when the operator named no address. */
    operatorPayoutAddress: address.nullable(),
  }),
  z.object({
    kind: z.literal('update-registrar'),
    proTxHash: hash,
    /** All three are named every time, also the ones that did not change. */
    operatorKey: z.string().min(1),
    votingAddress: address,
    payoutAddress: address.nullable(),
  }),
  z.object({
    kind: z.literal('revoke'),
    proTxHash: hash,
    reason: z.enum(['not-given', 'end-of-service', 'compromised-keys', 'change-of-keys']),
  }),
  z.object({
    kind: z.literal('quorum-commitment'),
    /** DeFCoN Core's number for the kind of quorum: 7 is Q60/41. */
    quorumType: z.number().int().nonnegative(),
    /** The block the quorum's members were chosen at. */
    quorumHash: hash,
    /** How many members this kind of quorum has; null for a kind the explorer does not know. */
    members: z.number().int().positive().nullable(),
    /** The members that completed the setup, and those that signed its result. Both 0: the quorum was not formed. */
    validMembers: z.number().int().nonnegative(),
    signers: z.number().int().nonnegative(),
  }),
  z.object({
    kind: z.literal('coinbase'),
    height,
    /** The block of the ChainLock the block reward carries; null when it carries none. */
    chainLockHeight: height.nullable(),
  }),
]);

export type SpecialTxContract = z.infer<typeof specialTxSchema>;
