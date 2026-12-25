import { specialTxSchema, type SpecialTxContract } from '@defcon/shared/dist/contracts';

/**
 * Reads what a special transaction did from the JSON DeFCoN Core gives for a transaction (`getblock`
 * with verbosity 2, `getrawtransaction`): its `type`, and the payload object that comes with it.
 * Written against Core v23.1.1: `TxToUniv` in src/core_write.cpp and the `ToJson` of each payload.
 */

type Payload = Record<string, unknown>;

const NO_HASH = '0'.repeat(64);

/** Members of each kind of quorum on mainnet (`src/llmq/params.h`). */
const QUORUM_MEMBERS: Record<number, number> = { 1: 50, 2: 400, 3: 400, 4: 100, 5: 60, 6: 25, 7: 60 };

/** The reasons an operator can give, by Core's number (`CProUpRevTx`). */
const REVOKE_REASONS = ['not-given', 'end-of-service', 'compromised-keys', 'change-of-keys'];

const isObject = (value: unknown): value is Payload => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Core writes a missing network address as "[::]:0". */
const serviceOf = (value: unknown) => (typeof value === 'string' && value.endsWith(':0') ? null : value);

/** The ChainLock in a block reward is given as its distance from the block before (`CalcCbTxBestChainlock`), with an all-zero signature when there is none. */
function chainLockHeightOf({ height, bestCLHeightDiff, bestCLSignature }: Payload): number | null {
  if (typeof height !== 'number' || typeof bestCLHeightDiff !== 'number') return null;
  if (typeof bestCLSignature !== 'string' || /^0*$/.test(bestCLSignature)) return null;
  return height - bestCLHeightDiff - 1;
}

/** By transaction type: the name of its payload, and the fields that are kept of it. */
const EXPLAINED: Record<number, { payload: string; describe: (payload: Payload, txid: unknown) => unknown }> = {
  1: {
    payload: 'proRegTx',
    describe: (p, txid) => ({
      kind: 'register',
      // A masternode is known by the transaction that registered it.
      proTxHash: txid,
      service: serviceOf(p.service),
      // Without a hash the collateral is an output of the registration itself.
      collateral: { txid: p.collateralHash === NO_HASH ? txid : p.collateralHash, vout: p.collateralIndex },
      operatorKey: p.pubKeyOperator,
      ownerAddress: p.ownerAddress,
      votingAddress: p.votingAddress,
      payoutAddress: p.payoutAddress ?? null,
      operatorReward: p.operatorReward,
    }),
  },
  2: {
    payload: 'proUpServTx',
    describe: (p) => ({
      kind: 'update-service',
      proTxHash: p.proTxHash,
      service: serviceOf(p.service),
      operatorPayoutAddress: p.operatorPayoutAddress ?? null,
    }),
  },
  3: {
    payload: 'proUpRegTx',
    describe: (p) => ({
      kind: 'update-registrar',
      proTxHash: p.proTxHash,
      operatorKey: p.pubKeyOperator,
      votingAddress: p.votingAddress,
      payoutAddress: p.payoutAddress ?? null,
    }),
  },
  4: {
    payload: 'proUpRevTx',
    describe: (p) => ({ kind: 'revoke', proTxHash: p.proTxHash, reason: REVOKE_REASONS[Number(p.reason)] }),
  },
  5: {
    payload: 'cbTx',
    describe: (p) => ({ kind: 'coinbase', height: p.height, chainLockHeight: chainLockHeightOf(p) }),
  },
  6: {
    payload: 'qcTx',
    describe: ({ commitment }) => isObject(commitment) && {
      kind: 'quorum-commitment',
      quorumType: commitment.llmqType,
      quorumHash: commitment.quorumHash,
      members: QUORUM_MEMBERS[Number(commitment.llmqType)] ?? null,
      validMembers: commitment.validMembersCount,
      signers: commitment.signersCount,
    },
  },
};

export interface SpecialTxFields {
  /** Core's number for the transaction's type, 0 for an ordinary one; absent when the node did not give it. */
  txType?: number;
  /** Absent for an ordinary transaction, a type that is not explained, and a payload that cannot be read. */
  special?: SpecialTxContract;
}

/** The type of a transaction and what it did, from the node's JSON of it. */
export function readSpecialTx(rawTx: unknown): SpecialTxFields {
  if (!isObject(rawTx) || typeof rawTx.type !== 'number' || !Number.isInteger(rawTx.type) || rawTx.type < 0) return {};
  const txType = rawTx.type;
  const explained = EXPLAINED[txType];
  const payload = explained && rawTx[explained.payload];
  if (!isObject(payload)) return { txType };
  // A payload that misses a field, or has one of another kind than expected, explains nothing.
  const special = specialTxSchema.safeParse(explained.describe(payload, rawTx.txid));
  return special.success ? { txType, special: special.data } : { txType };
}
