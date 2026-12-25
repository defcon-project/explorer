import { config } from '../config';
import { logger } from '../utils/logger';
import { rpcService } from './rpc.service';
import { bumpChainEpoch } from './chainEpoch.service';
import { invalidateChainTip } from './chainTip.service';
import { Block } from '../models/Block';
import { MasternodePayment } from '../models/MasternodePayment';
import { Transaction } from '../models/Transaction';
import { SyncState } from '../models/SyncState';

/**
 * Handles chain reorganization detection and rollback.
 * Accepts a callback for rebuilding the address index, keeping
 * the rebuild logic in the sync service where the helpers live.
 */
export class ReorgHandler {
  constructor(private readonly rebuildAddressIndex: () => Promise<void>) {}

  async checkForReorg(lastHeight: number): Promise<number> {
    const ourBlock = await Block.findOne({ height: lastHeight }).lean();
    if (!ourBlock) {
      const indexedTip = await Block.findOne({})
        .sort({ height: -1 })
        .select({ height: 1, hash: 1 })
        .lean<{ height: number; hash: string }>();
      const correctedHeight = indexedTip?.height ?? -1;
      const correctedHash = indexedTip?.hash ?? '';

      if (correctedHeight !== lastHeight) {
        logger.warn(
          `Sync state pointed to missing block at height ${lastHeight}; corrected to indexed tip ${correctedHeight}.`
        );
        await SyncState.findOneAndUpdate(
          { key: 'main' },
          {
            lastSyncedHeight: correctedHeight,
            lastSyncedHash: correctedHash,
            heartbeatAt: new Date(),
            addressRebuildRequired: true,
          },
          { upsert: true }
        );
      }

      return correctedHeight;
    }

    const daemonHash = await rpcService.getBlockHash(lastHeight);

    if (ourBlock.hash === daemonHash) {
      return lastHeight; // No reorg
    }

    logger.warn(`Chain reorg detected at height ${lastHeight}!`);

    // Walk backwards to find fork point, bounded by configured max depth. Everything stored above that point is
    // deleted, also what is stored above `lastHeight`, so that counts as well.
    const allowed = config.sync.reorgMaxDepth - (await this.storedAbove(lastHeight));
    let forkHeight = lastHeight;
    let traversed = 0;
    let forkPointFound = false;
    while (forkHeight > 0 && traversed < allowed) {
      forkHeight--;
      traversed++;
      const block = await Block.findOne({ height: forkHeight }).lean();
      if (!block) {
        forkPointFound = true;
        break;
      }

      const hash = await rpcService.getBlockHash(forkHeight);
      if (block.hash === hash) {
        forkPointFound = true;
        break;
      }
    }

    if (!forkPointFound && forkHeight > 0) {
      throw new Error(
        `Reorg depth exceeded configured limit (${config.sync.reorgMaxDepth}). Manual intervention required.`
      );
    }

    logger.warn(`Fork point: height ${forkHeight}. Rolling back...`);
    await this.rollbackToHeight(forkHeight);
    return forkHeight;
  }

  /**
   * Whether a block of the node can be written over what is stored: it stands on the stored block below it, and
   * nothing of another block is stored at its height. The node may go over to another chain at any moment, also
   * between two blocks of one run, and a block that was only half written has left transactions behind.
   */
  async fits(block: { hash: string; height: number; previousblockhash?: string }): Promise<boolean> {
    const { hash, height, previousblockhash } = block;
    const below = await Block.findOne({ height: height - 1 }).select({ hash: 1 }).lean<{ hash: string }>();
    if (below && previousblockhash && below.hash !== previousblockhash) return false;
    if (await Block.exists({ height, hash: { $ne: hash } })) return false;
    return !(await Transaction.exists({ blockheight: height, blockhash: { $ne: hash } }));
  }

  /**
   * For a block that does not fit: deletes what is stored of the chain the node has left, from the last common
   * block on, and returns the height of that block.
   */
  async leaveOldChain(height: number): Promise<number> {
    const below = height - 1;
    if (await Block.exists({ height: below })) {
      const kept = await this.checkForReorg(below);
      if (kept !== below) return kept;
    }
    // The block below is common to both chains: only what is stored from this height on has to go.
    if ((await this.storedAbove(below)) > config.sync.reorgMaxDepth) {
      throw new Error(`Reorg depth exceeded configured limit (${config.sync.reorgMaxDepth}). Manual intervention required.`);
    }
    logger.warn(`What is stored from height ${height} on is not on the node's chain. Rolling back...`);
    await this.rollbackToHeight(below);
    return below;
  }

  /** How many heights above this one are stored. */
  private async storedAbove(height: number): Promise<number> {
    const top = await Block.findOne({}).sort({ height: -1 }).select({ height: 1, hash: 1 }).lean<{ height: number }>();
    return top ? Math.max(0, top.height - height) : 0;
  }

  private async rollbackToHeight(height: number): Promise<void> {
    logger.warn(`Rollback to height ${height} started; rebuilding address index after delete.`);
    await SyncState.findOneAndUpdate(
      { key: 'main' },
      {
        addressRebuildRequired: true,
        heartbeatAt: new Date(),
      },
      { upsert: true }
    );

    // The blocks go last: the next sync finds the replacement by the stored block's hash. If the
    // transactions cannot be deleted, the block is still there and the rollback is done again;
    // without it, the old transactions would stay for good among those of the new chain.
    try {
      await MasternodePayment.deleteMany({ height: { $gt: height } });
      const txResult = await Transaction.deleteMany({ blockheight: { $gt: height } });
      const blockResult = await Block.deleteMany({ height: { $gt: height } });
      logger.info(
        `Rolled back ${blockResult.deletedCount} blocks, ${txResult.deletedCount} transactions`
      );
    } finally {
      // From here on no cached answer from before the rollback is served. Also when a deletion
      // failed: part of the old data may be gone.
      bumpChainEpoch();
      invalidateChainTip();
    }

    const indexedTip = await Block.findOne({})
      .sort({ height: -1 })
      .select({ height: 1, hash: 1 })
      .lean<{ height: number; hash: string }>();
    const correctedHeight = Math.min(height, indexedTip?.height ?? -1);
    const correctedHash = correctedHeight >= 0 ? (indexedTip?.hash ?? '') : '';

    // Persist corrected height/hash before rebuild so crashes during rebuild
    // still restart from a coherent chain position.
    await SyncState.findOneAndUpdate(
      { key: 'main' },
      {
        lastSyncedHeight: correctedHeight,
        lastSyncedHash: correctedHash,
        addressRebuildRequired: true,
        heartbeatAt: new Date(),
      },
      { upsert: true }
    );

    await this.rebuildAddressIndex();

    await SyncState.findOneAndUpdate(
      { key: 'main' },
      {
        addressRebuildRequired: false,
        heartbeatAt: new Date(),
      },
      { upsert: true }
    );
  }
}
