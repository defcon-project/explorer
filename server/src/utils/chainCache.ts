import { getChainEpoch } from '../services/chainEpoch.service';

export interface ChainCacheOptions<V> {
  /** How long an answer is served without asking the database again. */
  ttlMs: number;
  /** How old an answer may be and still stand in for a read that failed. Not given: it never does. */
  staleMs?: number;
  /** The most answers kept; the one used longest ago makes room. */
  maxEntries: number;
  /** Which answers are worth keeping. Not given: all of them. */
  keep?: (value: V) => boolean;
}

export interface ChainCache<K, V> {
  /**
   * The kept answer for `key`, or the one `load` reads. Requests that arrive while it is being read
   * share that read. `isCurrent` can turn down a kept answer that is out of date before its time; it
   * can still stand in for a failed read.
   */
  get(key: K, load: () => Promise<V>, isCurrent?: (value: V) => boolean): Promise<V>;
}

/**
 * A small in-memory cache for answers made from chain data. Each answer belongs to the chain epoch
 * its read started in. After a rollback an older answer counts as missing, a read that was already
 * running is not joined, and what it brings is not kept: it may have seen the replaced blocks.
 */
export function createChainCache<K, V>({ ttlMs, staleMs = 0, maxEntries, keep = () => true }: ChainCacheOptions<V>): ChainCache<K, V> {
  const answers = new Map<K, { epoch: number; atMs: number; value: V }>();
  const reads = new Map<K, { epoch: number; promise: Promise<V> }>();

  const kept = (key: K, maxAgeMs: number) => {
    const answer = answers.get(key);
    return answer && answer.epoch === getChainEpoch() && Date.now() - answer.atMs < maxAgeMs ? answer : null;
  };

  const store = (key: K, answer: { epoch: number; atMs: number; value: V }) => {
    // Set again, the answer moves to the end: the first one is the one used longest ago.
    answers.delete(key);
    if (answers.size >= maxEntries) answers.delete(answers.keys().next().value as K);
    answers.set(key, answer);
  };

  return {
    async get(key, load, isCurrent = () => true) {
      const fresh = kept(key, ttlMs);
      if (fresh && isCurrent(fresh.value)) {
        store(key, fresh);
        return fresh.value;
      }

      const epoch = getChainEpoch();
      const running = reads.get(key);
      const joined = running?.epoch === epoch;
      const read = joined ? running : { epoch, promise: Promise.resolve().then(load) };
      if (!joined) reads.set(key, read);

      try {
        const value = await read.promise;
        // Kept once, by the first request that gets it, unless the chain changed while it was read.
        if (reads.get(key) === read && epoch === getChainEpoch() && keep(value)) {
          store(key, { epoch, atMs: Date.now(), value });
        }
        return value;
      } catch (error) {
        const standIn = kept(key, staleMs);
        if (standIn) return standIn.value;
        throw error;
      } finally {
        if (reads.get(key) === read) reads.delete(key);
      }
    },
  };
}
