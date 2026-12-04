import { z } from 'zod';
import { PoseBanArchive, BEFORE_V231_ARCHIVE_KEY } from '../models/PoseBanArchive';
import { logger } from '../utils/logger';
import { rpcService } from './rpc.service';

/**
 * Where the chain is relative to the v23.1 upgrade, as far as the evidence goes.
 *
 * The activation height comes from the node (`getblockchaininfo.softforks.v231.height`), so a
 * release that moves the date moves this view with it. A node that does not report the height
 * leaves the era `unknown`; callers then keep the Q60 behaviour. Once the archive is frozen its
 * manifest also records the activation block, which covers a node that is briefly unreachable.
 */
export type PoseEraState =
  | { status: 'unknown'; tipHeight: number | null }
  | { status: 'pending'; v231Height: number; tipHeight: number }
  | { status: 'active'; v231Height: number; tipHeight: number | null; activatedAt: Date; activationHash: string };

const chainInfoSchema = z.object({
  blocks: z.number().int().nonnegative(),
  softforks: z.record(z.string(), z.unknown()).optional(),
});
const v231Schema = z.object({ height: z.number().int().positive() });
const blockHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const headerSchema = z.object({ hash: blockHashSchema.optional(), height: z.number().int().optional(), time: z.number().int().positive() });

/** The activation block never changes once it is buried under ChainLocks; keep it for the process lifetime. */
const activationByHeight = new Map<number, { hash: string; at: Date }>();

async function activationBlock(height: number): Promise<{ hash: string; at: Date }> {
  const cached = activationByHeight.get(height);
  if (cached) return cached;
  const hash = blockHashSchema.parse(await rpcService.call<string>('getblockhash', [height]));
  const header = headerSchema.parse(await rpcService.call('getblockheader', [hash]));
  if (header.hash && header.hash !== hash) throw new Error('v23.1 activation header does not match its hash');
  if (header.height != null && header.height !== height) throw new Error('v23.1 activation header has another height');
  const block = { hash, at: new Date(header.time * 1000) };
  activationByHeight.set(height, block);
  return block;
}

async function fromNode(): Promise<PoseEraState> {
  const info = chainInfoSchema.parse(await rpcService.call('getblockchaininfo'));
  const v231 = v231Schema.safeParse(info.softforks?.v231);
  if (!v231.success) return { status: 'unknown', tipHeight: info.blocks };
  const v231Height = v231.data.height;
  if (info.blocks < v231Height) return { status: 'pending', v231Height, tipHeight: info.blocks };
  const block = await activationBlock(v231Height);
  return { status: 'active', v231Height, tipHeight: info.blocks, activatedAt: block.at, activationHash: block.hash };
}

async function fromArchive(): Promise<PoseEraState | null> {
  const manifest = await PoseBanArchive.findOne(
    { key: BEFORE_V231_ARCHIVE_KEY },
    { cutoffHeight: 1, cutoffBlockHash: 1, cutoffAt: 1, _id: 0 },
  ).lean();
  if (!manifest) return null;
  return {
    status: 'active',
    v231Height: manifest.cutoffHeight,
    tipHeight: null,
    activatedAt: new Date(manifest.cutoffAt),
    activationHash: manifest.cutoffBlockHash,
  };
}

/** Never throws: missing evidence is `unknown`, not an error. */
export async function resolvePoseEra(): Promise<PoseEraState> {
  let nodeError: unknown = null;
  try {
    const state = await fromNode();
    if (state.status !== 'unknown') return state;
    // A node without the height may be an older build; a frozen archive still proves activation.
    const archived = await fromArchive().catch(() => null);
    return archived ?? state;
  } catch (error) {
    nodeError = error;
  }
  try {
    const archived = await fromArchive();
    if (archived) return archived;
  } catch (error) {
    logger.warn('PoSe era: archive manifest unavailable', error);
  }
  logger.warn('PoSe era: node did not answer; keeping the Q60 view', nodeError);
  return { status: 'unknown', tipHeight: null };
}

/** For tests only. */
export function resetPoseEraCacheForTests(): void {
  activationByHeight.clear();
}
