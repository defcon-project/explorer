/**
 * Counts how often data already read from the chain has stopped being true: the daemon replaced
 * blocks and the indexer removed the old ones, or the address index was rebuilt. What was read in an
 * earlier epoch describes a chain that no longer exists, so it is not served again, not even in
 * place of a read that failed. A new block on top of the chain does not start a new epoch.
 *
 * The indexer moves the count; caches of chain data compare it (`createChainCache`). This module
 * imports nothing, so both sides can use it.
 */
let epoch = 0;

export function getChainEpoch(): number {
  return epoch;
}

export function bumpChainEpoch(): void {
  epoch += 1;
}
