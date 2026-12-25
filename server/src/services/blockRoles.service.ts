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
export type SummaryBlock = { txids?: unknown; totalValueOutSat?: unknown };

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

/**
 * Groups the addresses that staked into wallets. A coinstake spends only coins of the wallet that
 * signs it (Core's -stakecombine gathers the wallet's own coins, from its other addresses too), so
 * every address among its inputs belongs to the staker's wallet, and two stakes that share an
 * address are one wallet. A wallet whose addresses never stake together in the window still counts
 * once per address.
 */
class StakerWallets {
  private readonly parent = new Map<string, string>();
  /** How many blocks each staking address won. */
  private readonly wins = new Map<string, number>();

  private root(address: string): string {
    let node = address;
    let up = this.parent.get(node);
    while (up !== undefined && up !== node) {
      // Skip a step on the way up, so later lookups are shorter.
      const grand = this.parent.get(up) ?? up;
      this.parent.set(node, grand);
      node = grand;
      up = this.parent.get(node);
    }
    return node;
  }

  private join(a: string, b: string): void {
    if (!this.parent.has(a)) this.parent.set(a, a);
    if (!this.parent.has(b)) this.parent.set(b, b);
    const ra = this.root(a);
    const rb = this.root(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }

  /** Records a coinstake that `staker` won. */
  add(staker: string, coinstake: RoleTx): void {
    this.wins.set(staker, (this.wins.get(staker) ?? 0) + 1);
    this.join(staker, staker);
    for (const input of Array.isArray(coinstake.vin) ? coinstake.vin : []) {
      const address = input?.address;
      if (typeof address === 'string' && address !== '') this.join(staker, address);
    }
  }

  /** How many blocks each wallet won, the busiest first; one entry for each wallet that won any. */
  blocksOfEach(): number[] {
    const blocks = new Map<string, number>();
    for (const [staker, won] of this.wins) blocks.set(this.root(staker), (blocks.get(this.root(staker)) ?? 0) + won);
    return [...blocks.values()].sort((a, b) => b - a);
  }
}

export interface RecentBlocksSummary {
  /**
   * How many wallets staked a block, read from each coinstake, with the addresses that one coinstake
   * spends counted as one wallet; undefined when no staker is identifiable.
   */
  stakers: number | undefined;
  /**
   * What ordinary transactions paid out, change included: each block's total without its reward and
   * its coinstake. Undefined when that is not known for every block, because a part would look like
   * the whole.
   */
  transferSat: bigint | undefined;
  /**
   * The part of the staked blocks, in percent with two decimals, that the four wallets with the most
   * of them won; undefined when no staker is identifiable.
   */
  topFourShare: number | undefined;
}

/** Who staked and what was transferred since `sinceTime` (unix seconds). */
export async function summarizeBlocksSince(sinceTime: number): Promise<RecentBlocksSummary> {
  const blocks = await Block.find({ time: { $gte: sinceTime } })
    .select({ _id: 0, height: 1, totalValueOutSat: 1, txids: { $slice: 2 } })
    .lean<SummaryBlock[]>();
  return summarizeBlocks(blocks);
}

/**
 * Who staked these blocks and what they transferred; each needs its first two `txids` and its
 * `totalValueOutSat`. All figures come from this one list and the blocks' first two transactions, so
 * a block that arrives meanwhile cannot be in one figure and not in the other.
 */
export async function summarizeBlocks(blocks: readonly SummaryBlock[]): Promise<RecentBlocksSummary> {
  if (blocks.length === 0) return { stakers: undefined, transferSat: 0n, topFourShare: undefined };

  const firstTwo = blocks.flatMap((block) =>
    Array.isArray(block.txids) ? block.txids.slice(0, 2).filter((txid): txid is string => typeof txid === 'string') : []
  );
  const txs = await Transaction.find({ txid: { $in: firstTwo } })
    .select({ ...ROLE_TX_PROJECTION, totalValueOutSat: 1 })
    .lean<RewardTx[]>();
  const txById = new Map(txs.map((tx) => [tx.txid, tx]));

  const wallets = new StakerWallets();
  let transferSat: bigint | undefined = 0n;
  for (const block of blocks) {
    const coinstake = Array.isArray(block.txids) ? txById.get(block.txids[1]) : undefined;
    const staker = stakerOf(coinstake);
    if (staker && coinstake) wallets.add(staker, coinstake);
    const sat = transferSatOf(block, txById);
    transferSat = sat == null || transferSat == null ? undefined : transferSat + sat;
  }
  const won = wallets.blocksOfEach();
  if (won.length === 0) return { stakers: undefined, transferSat, topFourShare: undefined };
  const sum = (blocksWon: number[]) => blocksWon.reduce((total, part) => total + part, 0);
  return { stakers: won.length, transferSat, topFourShare: Math.round((sum(won.slice(0, 4)) / sum(won)) * 10_000) / 100 };
}
