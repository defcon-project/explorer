import { describe, expect, it } from 'vitest';
import { awaitsChainLock } from '../../client/src/utils/chainLock';

// When a ChainLock is announced, an open page asks again only for the answers that show a block or
// a transaction as not locked yet. This is the rule that picks them.

describe('awaitsChainLock', () => {
  it('picks a block or a transaction that is not locked yet', () => {
    expect(awaitsChainLock({ height: 10, chainLocked: false })).toBe(true);
    expect(awaitsChainLock({ txid: 'a', blockheight: 10, chainLocked: false })).toBe(true);
  });

  it('leaves a locked one, and one the server said nothing about', () => {
    expect(awaitsChainLock({ height: 10, chainLocked: true })).toBe(false);
    expect(awaitsChainLock({ height: 10 })).toBe(false);
    expect(awaitsChainLock({ height: 10, chainLocked: null })).toBe(false);
    expect(awaitsChainLock({ height: 10, chainLocked: 'false' })).toBe(false);
    expect(awaitsChainLock({ height: 10, chainLocked: 0 })).toBe(false);
  });

  it('picks a block list with a row that is not locked yet', () => {
    const list = { data: [{ height: 12, chainLocked: false }, { height: 11, chainLocked: true }], cursor: {} };
    expect(awaitsChainLock(list)).toBe(true);
    expect(awaitsChainLock({ data: [{ height: 11, chainLocked: true }, { height: 10 }], cursor: {} })).toBe(false);
    expect(awaitsChainLock({ data: [], cursor: {} })).toBe(false);
  });

  it('picks the home page overview by its blocks', () => {
    const overview = { stats: {}, txs: [{ chainLocked: false }], blocks: [{ height: 11, chainLocked: true }] };
    // Only the blocks of the overview carry the state; its transactions are not looked at.
    expect(awaitsChainLock(overview)).toBe(false);
    expect(awaitsChainLock({ ...overview, blocks: [{ height: 12, chainLocked: false }, ...overview.blocks] })).toBe(true);
  });

  it('a replaced block the page still shows as waiting is picked: the server decides what it is now', () => {
    expect(awaitsChainLock({ height: 10, chainLocked: false, replaced: true })).toBe(true);
  });

  it('says no for anything that is not an answer', () => {
    for (const value of [undefined, null, 'chainLocked', 0, false, [], [{ chainLocked: false }]]) {
      expect(awaitsChainLock(value)).toBe(false);
    }
    expect(awaitsChainLock({ data: 'rows' })).toBe(false);
    expect(awaitsChainLock({ data: [null, 'row', 3] })).toBe(false);
    expect(awaitsChainLock({ blocks: { chainLocked: false } })).toBe(false);
  });
});
