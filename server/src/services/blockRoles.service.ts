import { Block } from '../models/Block';
import { Transaction } from '../models/Transaction';
import { blockRoles, exactSat, isCoinstake, stakerOf, type BlockProducer, type BlockRoles, type RoleTx } from '../utils/blockRoles';

const ROLE_TX_PROJECTION = {
  _id: 0,
  txid: 1,
  isCoinbase: 1,
  'vin.address': 1,
  'vout.valueSat': 1,
  'vout.scriptPubKey.addresses': 1,
  'vout.scriptPubKey.hex': 1,
};

/** The producer and masternode payee of one block, from its first two indexed transactions. */
export async function loadBlockRoles(txids: unknown): Promise<BlockRoles> {
  if (!Array.isArray(txids) || txids.length === 0) return blockRoles(txids, []);
  const firstTwo = txids.slice(0, 2).filter((txid): txid is string => typeof txid === 'string');
  const txs = await Transaction.find({ txid: { $in: firstTwo } })
    .select(ROLE_TX_PROJECTION)
    .lean<RoleTx[]>();
  return blockRoles(txids, txs);
}

/**
 * The producer of each listed block, from the blocks' first two transactions in one query. Each
 * block needs its first two `txids` (a `{ txids: { $slice: 2 } }` projection is enough); the list
 * comes back in the same order, without `txids`, with `producer` (null when unknown).
 */
export async function withBlockProducers<T extends { txids?: unknown }>(
  blocks: T[]
): Promise<Array<T & { producer: BlockProducer | null }>> {
  const firstTwo = blocks.flatMap((block) =>
    Array.isArray(block.txids) ? block.txids.slice(0, 2).filter((txid): txid is string => typeof txid === 'string') : []
  );
  const txs = firstTwo.length > 0
    ? await Transaction.find({ txid: { $in: firstTwo } }).select(ROLE_TX_PROJECTION).lean<RoleTx[]>()
    : [];
  return blocks.map(({ txids, ...block }) => ({ ...block, producer: blockRoles(txids, txs).producer }) as T & { producer: BlockProducer | null });
}

type RewardTx = RoleTx & { totalValueOutSat?: unknown };
type SummaryBlock = { txids?: unknown; totalValueOutSat?: unknown };

/** What a block's ordinary transactions paid out, or null when its reward or its stake is not known. */
function transferSatOf(block: SummaryBlock, txById: Map<unknown, RewardTx>): bigint | null {
  const total = exactSat(block.totalValueOutSat);
  if (total == null || !Array.isArray(block.txids) || block.txids.length === 0) return null;
  const coinbase = txById.get(block.txids[0]);
  if (coinbase?.isCoinbase !== true) return null;
  const rewards = [coinbase];
  if (block.txids.length > 1) {
    const second = txById.get(block.txids[1]);
    const stake = second ? isCoinstake(second) : null;
    if (!second || stake == null) return null;
    if (stake) rewards.push(second);
  }
  let transferSat = total;
  for (const tx of rewards) {
    const out = exactSat(tx.totalValueOutSat);
    if (out == null) return null;
    transferSat -= out;
  }
  return transferSat >= 0n ? transferSat : null;
}

export interface RecentBlocksSummary {
  /** How many different addresses staked a block, read from each coinstake; undefined when none is identifiable. */
  stakers: number | undefined;
  /**
   * What ordinary transactions paid out, change included: each block's total without its reward and
   * its coinstake. Undefined when that is not known for every block, because a part would look like
   * the whole.
   */
  transferSat: bigint | undefined;
}

/**
 * Who staked and what was transferred since `sinceTime` (unix seconds). Both come from one list of
 * blocks and their first two transactions, so a block that arrives meanwhile cannot be in one figure
 * and not in the other.
 */
export async function summarizeBlocksSince(sinceTime: number): Promise<RecentBlocksSummary> {
  const blocks = await Block.find({ time: { $gte: sinceTime } })
    .select({ _id: 0, height: 1, totalValueOutSat: 1, txids: { $slice: 2 } })
    .lean<SummaryBlock[]>();
  if (blocks.length === 0) return { stakers: undefined, transferSat: 0n };

  const firstTwo = blocks.flatMap((block) =>
    Array.isArray(block.txids) ? block.txids.slice(0, 2).filter((txid): txid is string => typeof txid === 'string') : []
  );
  const txs = await Transaction.find({ txid: { $in: firstTwo } })
    .select({ ...ROLE_TX_PROJECTION, totalValueOutSat: 1 })
    .lean<RewardTx[]>();
  const txById = new Map(txs.map((tx) => [tx.txid, tx]));

  const stakers = new Set<string>();
  let transferSat: bigint | undefined = 0n;
  for (const block of blocks) {
    const staker = Array.isArray(block.txids) ? stakerOf(txById.get(block.txids[1])) : null;
    if (staker) stakers.add(staker);
    const sat = transferSatOf(block, txById);
    transferSat = sat == null || transferSat == null ? undefined : transferSat + sat;
  }
  return { stakers: stakers.size > 0 ? stakers.size : undefined, transferSat };
}
