import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PoseBanArchive } from '../src/models/PoseBanArchive';
import { rpcService } from '../src/services/rpc.service';
import { resetPoseEraCacheForTests, resolvePoseEra } from '../src/services/poseEra.service';

const HASH = 'b'.repeat(64);
const ACTIVATED_SEC = Date.parse('2026-12-14T13:00:00Z') / 1000;

function mockManifest(row: Record<string, unknown> | null) {
  const query = { lean: vi.fn().mockResolvedValue(row) };
  return vi.spyOn(PoseBanArchive, 'findOne').mockReturnValue(query as never);
}

function mockNode(info: unknown, header: unknown = { hash: HASH, height: 187200, time: ACTIVATED_SEC }) {
  return vi.spyOn(rpcService, 'call').mockImplementation(async (method) => {
    if (method === 'getblockchaininfo') return info as never;
    if (method === 'getblockhash') return HASH as never;
    if (method === 'getblockheader') return header as never;
    throw new Error(`Unexpected RPC ${method}`);
  });
}

describe('v23.1 era resolution', () => {
  beforeEach(() => resetPoseEraCacheForTests());
  afterEach(() => vi.restoreAllMocks());

  it('reads the activation height from the node and waits until that block exists', async () => {
    mockManifest(null);
    mockNode({ blocks: 187199, softforks: { v231: { type: 'buried', active: true, height: 187200 } } });
    await expect(resolvePoseEra()).resolves.toEqual({ status: 'pending', v231Height: 187200, tipHeight: 187199 });
  });

  it('follows a moved activation height without a code change', async () => {
    mockManifest(null);
    mockNode({ blocks: 187300, softforks: { v231: { type: 'buried', active: false, height: 190000 } } });
    await expect(resolvePoseEra()).resolves.toMatchObject({ status: 'pending', v231Height: 190000 });
  });

  it('is active from the activation block and takes its time from the block header', async () => {
    mockManifest(null);
    const rpc = mockNode({ blocks: 187200, softforks: { v231: { type: 'buried', active: true, height: 187200 } } });
    const state = await resolvePoseEra();
    expect(state).toEqual({ status: 'active', v231Height: 187200, tipHeight: 187200, activatedAt: new Date(ACTIVATED_SEC * 1000), activationHash: HASH });
    expect(rpc).toHaveBeenCalledWith('getblockhash', [187200]);
    await resolvePoseEra();
    expect(rpc.mock.calls.filter(([method]) => method === 'getblockheader')).toHaveLength(1);
  });

  it('refuses a header that belongs to another block', async () => {
    mockManifest(null);
    mockNode({ blocks: 187300, softforks: { v231: { height: 187200 } } }, { hash: 'c'.repeat(64), height: 187200, time: ACTIVATED_SEC });
    await expect(resolvePoseEra()).resolves.toEqual({ status: 'unknown', tipHeight: null });
  });

  it('stays unknown on a node that does not report the height', async () => {
    mockManifest(null);
    mockNode({ blocks: 187300, softforks: {} });
    await expect(resolvePoseEra()).resolves.toEqual({ status: 'unknown', tipHeight: 187300 });
    mockNode({ blocks: 187300, softforks: { v231: { height: 'soon' } } });
    await expect(resolvePoseEra()).resolves.toEqual({ status: 'unknown', tipHeight: 187300 });
  });

  it('uses the frozen archive as proof of activation when the node cannot tell', async () => {
    mockManifest({ cutoffHeight: 187200, cutoffBlockHash: HASH, cutoffAt: new Date(ACTIVATED_SEC * 1000) });
    vi.spyOn(rpcService, 'call').mockRejectedValue(new Error('RPC unavailable'));
    await expect(resolvePoseEra()).resolves.toEqual({
      status: 'active', v231Height: 187200, tipHeight: null, activatedAt: new Date(ACTIVATED_SEC * 1000), activationHash: HASH,
    });
  });

  it('never throws when neither the node nor the database answers', async () => {
    vi.spyOn(PoseBanArchive, 'findOne').mockReturnValue({ lean: vi.fn().mockRejectedValue(new Error('db down')) } as never);
    vi.spyOn(rpcService, 'call').mockRejectedValue(new Error('RPC unavailable'));
    await expect(resolvePoseEra()).resolves.toEqual({ status: 'unknown', tipHeight: null });
  });
});
