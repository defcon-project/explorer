import { Block } from '../models/Block';

/**
 * Lightweight in-memory cache for the chain tip (latest block).
 * Eliminates 10+ redundant `Block.findOne().sort({height:-1})` DB calls
 * that previously ran on almost every API request.
 */

interface ChainTip {
  height: number;
  time: number;
  hash?: string;
}

let cached: { atMs: number; tip: ChainTip } | null = null;
let inFlight: Promise<ChainTip> | null = null;
/** How often the tip has moved. */
let moves = 0;

const TTL_MS = 10_000; // 10 seconds — fresh enough for explorer, avoids DB spam

export async function getChainTip(): Promise<ChainTip> {
  const now = Date.now();
  if (cached && now - cached.atMs < TTL_MS) {
    return cached.tip;
  }
  if (inFlight) return inFlight;

  const movesBefore = moves;
  const read = (async () => {
    const block = await Block.findOne()
      .sort({ height: -1 })
      .select({ height: 1, time: 1, hash: 1 })
      .lean<{ height: number; time: number; hash?: string }>();

    const tip: ChainTip = {
      height: block?.height ?? 0,
      time: block?.time ?? 0,
      hash: block?.hash,
    };

    // A read that was running when the tip moved may have seen the old one: it is not kept.
    if (moves === movesBefore) cached = { atMs: now, tip };
    return tip;
  })();

  inFlight = read;
  try {
    return await read;
  } finally {
    if (inFlight === read) inFlight = null;
  }
}

/** The indexer calls this when the tip moved: after a new block, and after a rollback. */
export function invalidateChainTip(): void {
  moves += 1;
  cached = null;
  inFlight = null;
}
