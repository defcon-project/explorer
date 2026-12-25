import { z } from 'zod';
import type { IPendingTransaction, TxLiveContract } from '@defcon/shared';
import { readSpecialTx } from '../domain/transactions/specialTx';
import { Transaction } from '../models/Transaction';
import { normalizeTransactionAmounts, satToString, coinAmount, type SatLike } from '../utils/amounts';
import { logger } from '../utils/logger';
import { PeriodicTask } from '../utils/periodicTask';
import { realtimeService } from './realtime.service';
import { rpcService } from './rpc.service';
import { normalizeSat } from './sync/addressIndexing';

/**
 * Follows the transactions that open pages show and that are not in a block the explorer holds:
 * whether the node has them in its mempool, and whether an InstantSend lock has arrived. One
 * background task asks the node for all of them together (`gettxchainlocks` and `getislocks`, at
 * most 100 ids a call, DeFCoN Core v23.1.1), so the node's work does not grow with the visitors.
 *
 * A request never asks the node about one transaction on its own. It puts the transaction on the
 * list and waits, for a short time, for the next shared read. Only a transaction the node finds
 * outside the blocks of its chain is then fetched (`getrawtransaction`, `getmempoolentry`): to show
 * it, and to tell one that waits in the mempool from one in a block that was replaced. A node with
 * a transaction index keeps the replaced blocks and reports both the same way.
 *
 * What is kept here is what the node said, with the time it said it. Whether a transaction is in a
 * block is not decided here: the routes read that from the database.
 */

const POLL_MS = 5_000;
/** How old the node's last answer about a transaction may be and still count as its state now. */
const MAX_AGE_MS = 15_000;
/** The shortest time between the starts of two reads, however many requests ask for one. */
const MIN_GAP_MS = 1_000;
/** How long a request waits for a read before it answers with what is known. */
const VIEW_WAIT_MS = 2_500;
const MAX_WATCHED = 500;
/** A transaction leaves the list this long after the last request for it. */
const KEEP_AFTER_VIEW_MS = 10 * 60_000;
/** The node takes at most 100 ids in one call. */
const BATCH = 100;
/** The most transactions fetched from the node in one read. */
const LOOKS_PER_READ = 20;
/**
 * A transaction the node finds outside the blocks of its chain is fetched again after this time.
 * One in a replaced block may have been sent again. One that waited may be in a replaced block by
 * now: a block can take it in and leave the chain between two reads.
 */
const LOOK_AGAIN_MS = 60_000;
/** The most inputs of one transaction looked up in the database. */
const MAX_RESOLVED_INPUTS = 200;

const TXID = /^[0-9a-f]{64}$/;

const chainAnswerSchema = z.object({
  height: z.number().int().min(-1),
  chainlock: z.boolean(),
  mempool: z.boolean(),
});
const lockAnswerSchema = z.union([z.literal('None'), z.object({ txid: z.string() }).passthrough()]);

const script = z.object({
  asm: z.string().optional(),
  hex: z.string().optional(),
  reqSigs: z.number().optional(),
  type: z.string().optional(),
  address: z.string().optional(),
  addresses: z.array(z.string()).optional(),
}).passthrough();
const rawTxSchema = z.object({
  txid: z.string(),
  // Only for a transaction the node has in a block; the height is -1 when that block is not in its chain.
  blockhash: z.string().optional(),
  height: z.number().int().optional(),
  version: z.number().int(),
  size: z.number().int().nonnegative(),
  locktime: z.number().int().nonnegative(),
  vin: z.array(z.object({
    txid: z.string().optional(),
    vout: z.number().int().nonnegative().optional(),
    coinbase: z.string().optional(),
    sequence: z.number(),
    scriptSig: z.object({ asm: z.string(), hex: z.string() }).optional(),
  }).passthrough()),
  vout: z.array(z.object({
    value: z.number().optional(),
    // Text when a JavaScript number cannot hold the amount (`rpc.service.ts`).
    valueSat: z.union([z.number(), z.string().regex(/^\d+$/)]).optional(),
    n: z.number().int().nonnegative(),
    scriptPubKey: script,
  }).passthrough()),
}).passthrough();
const mempoolEntrySchema = z.object({
  time: z.number().int().positive().optional(),
  fees: z.object({ base: z.number().nonnegative().optional() }).passthrough().optional(),
  // A string in this node: "true", "false", or "unknown" while InstantSend is not running.
  instantlock: z.string().optional(),
}).passthrough();

type NodeState = 'unknown' | 'mempool' | 'mined' | 'left-mempool';
type PendingBody = Omit<IPendingTransaction, 'txid' | 'pending' | 'confirmations' | 'live'>;

type Entry = {
  txid: string;
  lastViewedAtMs: number;
  /** When the node last answered about it; 0: never. */
  checkedAtMs: number;
  state: NodeState;
  minedHeight: number | null;
  seenInMempool: boolean;
  /** The node's last answer: it has the transaction, but in no block of its chain. */
  outsideChain: boolean;
  /**
   * What fetching such a transaction showed: it waits in the mempool (true), or it is in a block
   * that was replaced (false). `null`: not fetched since the node last reported it that way.
   */
  waiting: boolean | null;
  lookedAtMs: number;
  instantLock: TxLiveContract['instantLock'];
  firstSeenAt: number | null;
  body: PendingBody | null;
  /** A request found it in the database: the node is not asked about it until one does not. */
  indexed: boolean;
  /** A request got an answer about it: from then on the open pages are told when it changes. */
  told: boolean;
};

export type TxWatchAnswer =
  | { known: true; tx: IPendingTransaction }
  /** `not-known`: the node does not have it. `unavailable`: the node could not be asked. */
  | { known: false; node: 'not-known' | 'unavailable' };

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += size) out.push(items.slice(at, at + size));
  return out;
}

/** What a page can see of an entry: a change of it is told to the open pages. */
function visibleState(entry: Entry): string {
  return [entry.state, entry.minedHeight, entry.instantLock, entry.firstSeenAt, entry.body ? 1 : 0].join('|');
}

export class TxWatchService {
  private readonly entries = new Map<string, Entry>();
  /** The genesis coinbase: `gettxchainlocks` refuses the whole call when it is among the ids. */
  private genesisTxid: string | null = null;
  private queued: Promise<void> | null = null;
  private queuedAll = false;
  private running: Promise<void> | null = null;
  private lastReadStartMs = 0;

  private readonly task = new PeriodicTask({
    intervalMs: POLL_MS,
    run: () => this.readSoon(true),
    onError: (error) => logger.debug('The followed transactions could not be read:', error),
  });

  start(): Promise<void> {
    return this.task.start();
  }

  stop(): void {
    this.task.stop();
  }

  /**
   * For a transaction that is not in the database: what the node says of it. The transaction goes
   * on the list; a first request waits for the next shared read of the node, a later one gets the
   * kept state.
   */
  async view(txid: string): Promise<TxWatchAnswer> {
    const entry = this.entry(txid);
    entry.indexed = false;
    if (!this.isCurrent(entry)) await this.waitForRead();
    const answer = this.answer(entry);
    entry.told = true;
    return answer;
  }

  /**
   * For a transaction that is in the database: what was seen of it while it waited, if a page
   * followed it then. Does not put it on the list and never waits.
   */
  observed(txid: string): TxLiveContract | undefined {
    const entry = this.entries.get(txid);
    if (!entry) return undefined;
    entry.lastViewedAtMs = Date.now();
    entry.indexed = true;
    // Its block may be replaced later. What the node said before the block says nothing of where
    // the transaction is then: the node is asked anew. What was seen while it waited stays.
    entry.state = 'unknown';
    entry.minedHeight = null;
    entry.checkedAtMs = 0;
    entry.outsideChain = false;
    entry.waiting = null;
    if (entry.firstSeenAt == null && entry.instantLock === 'unknown') return undefined;
    return { firstSeenAt: entry.firstSeenAt, instantLock: entry.instantLock };
  }

  /** One read of the node for every followed transaction; the background task's work. */
  refresh(): Promise<void> {
    return this.readSoon(true);
  }

  private entry(txid: string): Entry {
    const nowMs = Date.now();
    let entry = this.entries.get(txid);
    if (!entry) {
      if (this.entries.size >= MAX_WATCHED) this.dropLeastRecentlyViewed();
      entry = {
        txid,
        lastViewedAtMs: nowMs,
        checkedAtMs: 0,
        state: 'unknown',
        minedHeight: null,
        seenInMempool: false,
        outsideChain: false,
        waiting: null,
        lookedAtMs: 0,
        instantLock: 'unknown',
        firstSeenAt: null,
        body: null,
        indexed: false,
        told: false,
      };
      this.entries.set(txid, entry);
    }
    entry.lastViewedAtMs = nowMs;
    return entry;
  }

  private dropLeastRecentlyViewed(): void {
    let oldest: Entry | null = null;
    for (const entry of this.entries.values()) {
      if (!oldest || entry.lastViewedAtMs < oldest.lastViewedAtMs) oldest = entry;
    }
    if (oldest) this.entries.delete(oldest.txid);
  }

  private isCurrent(entry: Entry): boolean {
    if (entry.checkedAtMs === 0) return false;
    const ageMs = Date.now() - entry.checkedAtMs;
    // An answer from the future means the server's clock was set back: its age is not known.
    return ageMs >= 0 && ageMs <= MAX_AGE_MS;
  }

  private answer(entry: Entry): TxWatchAnswer {
    const current = this.isCurrent(entry);
    if (entry.state === 'unknown') return { known: false, node: current ? 'not-known' : 'unavailable' };

    const live: TxLiveContract = {
      firstSeenAt: entry.firstSeenAt,
      instantLock: entry.instantLock,
      state: entry.state,
      checkedAt: Math.floor(entry.checkedAtMs / 1000),
      stale: !current,
    };
    if (entry.state === 'mined' && entry.minedHeight != null) live.minedHeight = entry.minedHeight;
    return { known: true, tx: { ...entry.body, txid: entry.txid, pending: true, confirmations: 0, live } };
  }

  /** Waits for a read that starts after this call, but not longer than a request may take. */
  private async waitForRead(): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, VIEW_WAIT_MS);
      timer.unref?.();
    });
    try {
      await Promise.race([this.readSoon(false), limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The next read: one for everybody who asks before it starts, never two at a time, and not
   * sooner than MIN_GAP_MS after the start of the one before. `all`: every followed transaction
   * (the background task); otherwise only those without a current answer (a new request).
   */
  private readSoon(all: boolean): Promise<void> {
    if (all) this.queuedAll = true;
    if (this.queued) return this.queued;

    const queued = (this.running ?? Promise.resolve())
      .then(async () => {
        // Never longer than the gap itself: after the server's clock is set back, the last start
        // is in the future.
        const waitMs = Math.min(MIN_GAP_MS, this.lastReadStartMs + MIN_GAP_MS - Date.now());
        if (waitMs > 0) await sleep(waitMs);
      })
      .then(() => {
        const readAll = this.queuedAll;
        this.queued = null;
        this.queuedAll = false;
        this.lastReadStartMs = Date.now();
        const read: Promise<void> = this.read(readAll)
          .catch((error) => {
            logger.debug('The followed transactions could not be read:', error);
          })
          .finally(() => {
            if (this.running === read) this.running = null;
          });
        this.running = read;
        return read;
      });
    this.queued = queued;
    return queued;
  }

  private async read(all: boolean): Promise<void> {
    const nowMs = Date.now();
    for (const entry of this.entries.values()) {
      if (nowMs - entry.lastViewedAtMs > KEEP_AFTER_VIEW_MS) this.entries.delete(entry.txid);
    }
    const asked = [...this.entries.values()].filter((entry) => !entry.indexed && (all || !this.isCurrent(entry)));
    if (asked.length === 0) return;

    const genesis = await this.genesisCoinbase();
    const before = new Map(asked.map((entry) => [entry, visibleState(entry)]));

    try {
      for (const group of chunks(asked.filter((entry) => entry.txid !== genesis), BATCH)) {
        const ids = group.map((entry) => entry.txid);
        const [chain, locks] = await Promise.all([
          rpcService.call('gettxchainlocks', [ids]),
          rpcService.call('getislocks', [ids]),
        ]);
        // The whole answer is checked before any of it is taken.
        const chainAnswers = z.array(chainAnswerSchema).length(ids.length).parse(chain);
        const lockAnswers = z.array(lockAnswerSchema).length(ids.length).parse(locks);
        lockAnswers.forEach((lock, index) => {
          if (lock !== 'None' && lock.txid.toLowerCase() !== ids[index]) {
            throw new Error('getislocks answered for another transaction');
          }
        });
        const atMs = Date.now();
        group.forEach((entry, index) => this.apply(entry, chainAnswers[index], lockAnswers[index] !== 'None', atMs));
      }
      // The node cannot be asked about the genesis coinbase: it is in no mempool.
      for (const entry of asked) {
        if (entry.txid === genesis) entry.checkedAtMs = Date.now();
      }

      const lookNowMs = Date.now();
      const notSeenYet = (entry: Entry) => entry.waiting === null || (entry.waiting && !entry.body);
      const due = asked.filter((entry) => entry.outsideChain && (
        notSeenYet(entry)
        // After the server's clock was set back the last look is dated in the future: look again.
        || lookNowMs < entry.lookedAtMs
        || lookNowMs - entry.lookedAtMs >= LOOK_AGAIN_MS
      ));
      // A page waits for those not seen yet: they go before the ones that are fetched again.
      due.sort((a, b) => Number(notSeenYet(b)) - Number(notSeenYet(a)));
      for (const entry of due.slice(0, LOOKS_PER_READ)) await this.look(entry);
    } finally {
      // Also after a read that failed half way: what it did change is told.
      for (const [entry, was] of before) {
        // A request that still waits for this very read gets the new state as its answer and needs
        // no message. One that was answered before, also with "the node cannot be asked", does.
        if (entry.told && was !== visibleState(entry)) realtimeService.publishTxStatus({ txid: entry.txid });
      }
    }
  }

  private apply(entry: Entry, chain: z.infer<typeof chainAnswerSchema>, locked: boolean, atMs: number): void {
    entry.checkedAtMs = atMs;
    // The node says "mempool" of every transaction it finds outside the blocks of its chain.
    entry.outsideChain = chain.height < 0 && chain.mempool;
    if (chain.height >= 0) {
      entry.state = 'mined';
      entry.minedHeight = chain.height;
      entry.waiting = null;
    } else if (entry.outsideChain && entry.waiting !== false) {
      // Waiting, unless fetching it shows a replaced block (`look`). It counts as seen in the
      // mempool only after that.
      entry.state = 'mempool';
      entry.minedHeight = null;
    } else {
      // Not waiting, and the node gives no block of its chain: it reports a mined transaction only
      // with a transaction index. One that was never seen waiting is not known as a waiting one.
      if (!entry.outsideChain) entry.waiting = null;
      entry.state = entry.seenInMempool ? 'left-mempool' : 'unknown';
      entry.minedHeight = null;
    }
    if (locked) entry.instantLock = 'locked';
    // "No lock" counts only for a transaction that was seen waiting: the node forgets the lock of a
    // transaction some time after its block is final.
    else if (entry.instantLock === 'unknown' && entry.seenInMempool) entry.instantLock = 'none-seen';
  }

  private async genesisCoinbase(): Promise<string> {
    if (!this.genesisTxid) {
      const hash = await rpcService.call<string>('getblockhash', [0]);
      const block = await rpcService.call<{ tx?: unknown[] }>('getblock', [hash, 1]);
      const txid = typeof block?.tx?.[0] === 'string' ? block.tx[0].toLowerCase() : '';
      if (!TXID.test(txid)) throw new Error('The node did not give the genesis coinbase id');
      this.genesisTxid = txid;
    }
    return this.genesisTxid;
  }

  /**
   * Fetches a transaction the node found outside the blocks of its chain. One that comes with a
   * block is in a block that was replaced; one without waits in the mempool, and is kept to be
   * shown. A failure leaves it for the next read.
   */
  private async look(entry: Entry): Promise<void> {
    const rawAnswer = await rpcService.call('getrawtransaction', [entry.txid, true]).catch(() => null);
    const raw = rawTxSchema.safeParse(rawAnswer);
    if (!raw.success || raw.data.txid.toLowerCase() !== entry.txid) return;
    entry.lookedAtMs = Date.now();

    if (raw.data.blockhash != null) {
      if (raw.data.height != null && raw.data.height >= 0) {
        // Its block joined the chain between the two answers.
        entry.state = 'mined';
        entry.minedHeight = raw.data.height;
        entry.outsideChain = false;
        entry.waiting = null;
        return;
      }
      entry.waiting = false;
      entry.state = entry.seenInMempool ? 'left-mempool' : 'unknown';
      entry.minedHeight = null;
      return;
    }

    entry.waiting = true;
    entry.seenInMempool = true;
    entry.state = 'mempool';
    entry.minedHeight = null;
    // Only now: the node has a mempool entry for a waiting transaction alone, and answers with an
    // error for any other.
    const mempoolAnswer = await rpcService.call('getmempoolentry', [entry.txid]).catch(() => null);
    const mempool = mempoolEntrySchema.safeParse(mempoolAnswer);
    if (mempool.success) {
      const seenAt = mempool.data.time ?? null;
      // After a replaced block the node counts its wait from the return: the first time stays.
      if (seenAt != null && (entry.firstSeenAt == null || seenAt < entry.firstSeenAt)) entry.firstSeenAt = seenAt;
      if (mempool.data.instantlock === 'true') entry.instantLock = 'locked';
    }
    // This read's `getislocks` gave no lock for it, or it would be locked by now.
    if (entry.instantLock === 'unknown') entry.instantLock = 'none-seen';
    if (!entry.body) entry.body = await this.body(raw.data, mempool.success ? mempool.data : null);
  }

  /** The transaction in the shape of a stored one, as far as it is known before its block. */
  private async body(raw: z.infer<typeof rawTxSchema>, mempool: z.infer<typeof mempoolEntrySchema> | null): Promise<PendingBody> {
    const inputs = await this.resolveInputs(raw.vin).catch(() => new Map<string, { valueSat: bigint; address?: string }>());
    let totalIn: bigint | null = 0n;
    const vin = raw.vin.map((input) => {
      const base = { txid: input.txid, vout: input.vout, coinbase: input.coinbase, sequence: input.sequence, scriptSig: input.scriptSig };
      const spent = input.txid != null && input.vout != null ? inputs.get(`${input.txid}:${input.vout}`) : undefined;
      if (!spent) {
        totalIn = null;
        return base;
      }
      if (totalIn != null) totalIn += spent.valueSat;
      return { ...base, valueSat: satToString(spent.valueSat), value: coinAmount(spent.valueSat), address: spent.address };
    });

    let totalOut = 0n;
    const vout = raw.vout.map((output) => {
      const valueSat = normalizeSat(output.valueSat, output.value);
      totalOut += valueSat;
      const { asm = '', hex = '', reqSigs, type = 'nonstandard', address, addresses } = output.scriptPubKey;
      return {
        valueSat: valueSat as SatLike,
        n: output.n,
        scriptPubKey: { asm, hex, reqSigs, type, addresses: addresses ?? (address ? [address] : []) },
      };
    });

    // The node's own figure first; without it, what the known inputs leave over the outputs.
    const feeCoin = mempool?.fees?.base;
    const feeSat = feeCoin != null ? normalizeSat(undefined, feeCoin) : totalIn != null && totalIn >= totalOut ? totalIn - totalOut : null;

    // The stored transactions' own formatting (amounts as strings, coin values, the donation mark).
    const amounts = normalizeTransactionAmounts({
      vout,
      totalValueOutSat: totalOut,
      totalValueInSat: totalIn ?? 0n,
      feeSat: feeSat ?? 0n,
    }) as unknown as PendingBody & { vin?: unknown };
    if (totalIn == null) {
      delete amounts.totalValueInSat;
      delete amounts.totalValueIn;
    }
    if (feeSat == null) {
      delete amounts.feeSat;
      delete amounts.fee;
    }

    return {
      ...amounts,
      ...readSpecialTx(raw),
      version: raw.version,
      size: raw.size,
      locktime: raw.locktime,
      vin,
      isCoinbase: false,
    };
  }

  /** Amount and first address of the outputs these inputs spend, as far as the database holds them. */
  private async resolveInputs(
    vin: z.infer<typeof rawTxSchema>['vin']
  ): Promise<Map<string, { valueSat: bigint; address?: string }>> {
    const wanted = vin
      .filter((input) => typeof input.txid === 'string' && TXID.test(input.txid) && input.vout != null)
      .slice(0, MAX_RESOLVED_INPUTS) as Array<{ txid: string; vout: number }>;
    const resolved = new Map<string, { valueSat: bigint; address?: string }>();
    if (wanted.length === 0) return resolved;

    const spent = await Transaction.find({ txid: { $in: [...new Set(wanted.map((input) => input.txid))] } })
      .select({ txid: 1, 'vout.n': 1, 'vout.valueSat': 1, 'vout.scriptPubKey.addresses': 1 })
      .lean<Array<{ txid: string; vout?: Array<{ n?: number; valueSat?: SatLike; scriptPubKey?: { addresses?: string[] } }> }>>();
    const byTxid = new Map(spent.map((tx) => [tx.txid, tx.vout ?? []]));
    for (const input of wanted) {
      const output = byTxid.get(input.txid)?.[input.vout];
      // The stored outputs are in the transaction's order; one out of place is not trusted.
      if (!output || output.n !== input.vout || output.valueSat == null) continue;
      resolved.set(`${input.txid}:${input.vout}`, {
        valueSat: normalizeSat(output.valueSat),
        address: output.scriptPubKey?.addresses?.[0],
      });
    }
    return resolved;
  }
}

export const txWatchService = new TxWatchService();
