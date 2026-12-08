import { z } from 'zod';
import { V231_ACTIVATION_HEIGHT } from '@defcon/shared';
import { logger } from '../utils/logger';
import { rpcService } from './rpc.service';

/**
 * The block from which DeFCoN Core v23.1 pays a masternode 5 000 DFCN instead of 10 000.
 *
 * The node's own value (`getblockchaininfo.softforks.v231.height`) comes first, as for the PoSe
 * era, so a release that moves the activation moves the reward split with it. When the node does
 * not answer or does not report the height, the last height it reported stays in use, and before
 * it has reported one, the height built into Core v23.1.1.
 *
 * Only the first use waits for the node. After that the known height is returned at once and the
 * node is asked again in the background once a minute, so a slow node never holds up a response.
 */
const RECHECK_MS = 60_000;
const chainInfoSchema = z.object({
  softforks: z.object({ v231: z.object({ height: z.number().int().positive() }) }),
});

let nodeHeight: number | null = null;
let checkedAtMs: number | null = null;
let inFlight: Promise<void> | null = null;

async function queryNode(): Promise<void> {
  try {
    const parsed = chainInfoSchema.safeParse(await rpcService.getBlockchainInfo());
    if (parsed.success) {
      nodeHeight = parsed.data.softforks.v231.height;
    } else {
      logger.debug('v23.1 activation: the node does not report softforks.v231.height');
    }
  } catch (error) {
    logger.debug('v23.1 activation: the node did not answer', error);
  }
}

function askNode(): Promise<void> {
  inFlight ??= queryNode().finally(() => {
    checkedAtMs = Date.now();
    inFlight = null;
  });
  return inFlight;
}

/** Never throws. */
export async function resolveV231ActivationHeight(): Promise<number> {
  if (checkedAtMs === null) {
    await askNode();
  } else if (Date.now() - checkedAtMs >= RECHECK_MS) {
    void askNode();
  }
  return nodeHeight ?? V231_ACTIVATION_HEIGHT;
}

/** For tests only. */
export function resetV231ActivationForTests(): void {
  nodeHeight = null;
  checkedAtMs = null;
  inFlight = null;
}
