import { describe, expect, it } from 'vitest';
import {
  afterNotFound,
  hasInputsAndOutputs,
  notFoundNode,
  txLiveView,
  waitingBlockFact,
} from '../../client/src/components/flow/txLiveModel';

// What the transaction page says of a transaction on its way into the chain. The rule is the
// page's own (client/src/components/flow/txLiveModel.ts); the server's answers are played here.

type Tx = Parameters<typeof txLiveView>[0];
const format = (value: number) => value.toLocaleString('en-US');
const SEEN = 1_797_854_400;
const CHECKED = 1_797_854_410;

const waiting = (live: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  txid: 'a'.repeat(64), pending: true, confirmations: 0,
  live: { firstSeenAt: SEEN, instantLock: 'none-seen', state: 'mempool', checkedAt: CHECKED, stale: false, ...live },
  ...extra,
}) as unknown as Tx;
const inBlock = (extra: Record<string, unknown> = {}) => ({
  txid: 'a'.repeat(64), blockhash: 'b'.repeat(64), blockheight: 191_300, blocktime: SEEN + 60, confirmations: 2, ...extra,
}) as unknown as Tx;

const view = (tx: Tx) => {
  const result = txLiveView(tx, format);
  if (!result) throw new Error('expected a status');
  return result;
};
const steps = (tx: Tx) => Object.fromEntries(view(tx).steps.map((step) => [step.key, step]));
const states = (tx: Tx) => view(tx).steps.map((step) => step.state);
const notFound = (node?: string) => ({ response: { status: 404, data: { error: { code: 'NOT_FOUND', ...(node ? { node } : {}) } } } });

describe('the status of a transaction on its way into the chain', () => {
  it('is not shown for a transaction in a block that the explorer did not follow', () => {
    expect(txLiveView(inBlock(), format)).toBeNull();
    expect(txLiveView(inBlock({ chainLocked: false }), format)).toBeNull();
  });

  it('has four steps, always in the same order', () => {
    expect(view(waiting()).steps.map((step) => [step.key, step.label])).toEqual([
      ['seen', 'Seen by our node'],
      ['instantsend', 'InstantSend lock'],
      ['block', 'Included in a block'],
      ['chainlock', 'ChainLocked'],
    ]);
  });

  describe('while the transaction waits in the mempool', () => {
    it('says when the node first saw it, waits for the lock and the block, and leaves the ChainLock for later', () => {
      const status = view(waiting());

      expect(status.headline).toBe('Waiting for a block');
      expect(states(waiting())).toEqual(['done', 'waiting', 'waiting', 'later']);
      expect(steps(waiting()).seen).toMatchObject({ at: SEEN, detail: '' });
      expect(steps(waiting()).instantsend.detail).toBe('No lock yet');
      expect(steps(waiting()).block.detail).toBe('Waiting for a block');
      expect(steps(waiting()).block).not.toHaveProperty('blockHeight');
      expect(steps(waiting()).chainlock.detail).toBe('After its block');
      expect(waitingBlockFact(waiting(), format)).toBe('Not in a block yet');
      expect(status).toMatchObject({ note: null, stale: false });
    });

    it('marks the InstantSend step done once the node holds the lock', () => {
      const tx = waiting({ instantLock: 'locked' });

      expect(states(tx)).toEqual(['done', 'done', 'waiting', 'later']);
      expect(steps(tx).instantsend.detail).toBe('Locked');
    });

    it('does not make up a time the node did not give', () => {
      for (const firstSeenAt of [null, 0, -5, Number.NaN, '1797854400']) {
        const seen = steps(waiting({ firstSeenAt })).seen;
        expect(seen, String(firstSeenAt)).toMatchObject({ state: 'done', detail: 'Time not recorded' });
        expect(seen, String(firstSeenAt)).not.toHaveProperty('at');
      }
    });

    it('says "not known" of a lock the server did not report', () => {
      expect(steps(waiting({ instantLock: 'unknown' })).instantsend).toMatchObject({ state: 'unknown', detail: 'Not known' });
      expect(steps(waiting({ instantLock: 'maybe' })).instantsend).toMatchObject({ state: 'unknown', detail: 'Not known' });
    });
  });

  describe('when the node has it in a block the explorer has not read yet', () => {
    const tx = waiting({ state: 'mined', minedHeight: 191_300, firstSeenAt: null, instantLock: 'unknown' });

    it('names the block without a link, and does not claim it was seen waiting', () => {
      expect(view(tx).headline).toBe('In block #191,300');
      expect(states(tx)).toEqual(['unknown', 'unknown', 'done', 'later']);
      expect(steps(tx).seen.detail).toBe('Not followed before its block');
      expect(steps(tx).block.detail).toBe('Block #191,300, not read by the explorer yet');
      expect(steps(tx).block).not.toHaveProperty('blockHeight');
      expect(steps(tx).chainlock.detail).toBe('After the explorer reads its block');
    });

    it('names the same block in the heading, in the block step and in the "Block" fact', () => {
      expect(waitingBlockFact(tx, format)).toBe('#191,300, not read by the explorer yet');
      for (const text of [view(tx).headline, steps(tx).block.detail, waitingBlockFact(tx, format)]) {
        expect(text).toContain('#191,300');
      }
    });

    it('keeps what was seen while it waited', () => {
      const followed = waiting({ state: 'mined', minedHeight: 191_300, instantLock: 'locked' });

      expect(states(followed)).toEqual(['done', 'done', 'done', 'later']);
    });

    it('does not name a block without a valid height', () => {
      for (const minedHeight of [undefined, -1, 1.5, '191300']) {
        const odd = waiting({ state: 'mined', minedHeight });
        expect(view(odd).headline, String(minedHeight)).toBe('Status not known');
        expect(steps(odd).block, String(minedHeight)).toMatchObject({ state: 'unknown', detail: 'Not known' });
        expect(steps(odd).chainlock, String(minedHeight)).toMatchObject({ state: 'unknown', detail: 'Not known' });
        expect(waitingBlockFact(odd, format), String(minedHeight)).toBe('Not known');
      }
    });
  });

  describe('when our node no longer has the transaction waiting', () => {
    const tx = waiting({ state: 'left-mempool' });

    // The node reports no block for it. A node without a transaction index reports none for a
    // transaction a block holds, either: this is "not known", not "in no block".
    it('leaves the block step open, and says that a block may hold the transaction', () => {
      const status = view(tx);

      expect(status.headline).toBe("Not in our node's mempool");
      expect(states(tx)).toEqual(['done', 'unknown', 'unknown', 'unknown']);
      expect(steps(tx).block.detail).toBe('Not waiting in our node any more');
      expect(steps(tx).instantsend.detail).toBe('No lock seen');
      expect(waitingBlockFact(tx, format)).toBe('Not known');
      expect(status.note).toBe('Our node no longer has this transaction waiting. It may have been replaced or dropped, '
        + 'or a block may already hold it: this page shows it as soon as the explorer has read that block.');
    });

    it('still shows a lock that was seen', () => {
      expect(steps(waiting({ state: 'left-mempool', instantLock: 'locked' })).instantsend.state).toBe('done');
    });
  });

  describe('when the server does not say where the node has it', () => {
    it('says "not known" of the block in the heading, in the block step and in the "Block" fact', () => {
      const bare = { txid: 'a'.repeat(64), pending: true, confirmations: 0 } as unknown as Tx;
      for (const tx of [bare, waiting({ state: undefined }), waiting({ state: 'confirmed' }), waiting({ state: 7 })]) {
        const said = JSON.stringify(tx.live ?? null);
        expect(view(tx).headline, said).toBe('Status not known');
        expect(steps(tx).block, said).toMatchObject({ state: 'unknown', detail: 'Not known' });
        expect(steps(tx).chainlock, said).toMatchObject({ state: 'unknown', detail: 'Not known' });
        expect(waitingBlockFact(tx, format), said).toBe('Not known');
      }
    });
  });

  it('says that no block has the transaction only while our node holds it waiting', () => {
    const everything = (tx: Tx) => [
      view(tx).headline, view(tx).note, waitingBlockFact(tx, format), ...view(tx).steps.map((step) => step.detail),
    ].join(' | ');
    const noBlock = /not in a block|no block|waiting for a block/i;

    expect(everything(waiting())).toMatch(noBlock);
    for (const live of [
      { state: 'mined', minedHeight: 191_300 },
      { state: 'mined', minedHeight: undefined },
      { state: 'left-mempool' },
      { state: undefined },
    ]) {
      expect(everything(waiting(live)), JSON.stringify(live)).not.toMatch(noBlock);
    }
  });

  describe('when the node could not be asked', () => {
    it('says since when, and keeps the last state', () => {
      const status = view(waiting({ stale: true }));

      expect(status).toMatchObject({ stale: true, checkedAt: CHECKED, headline: 'Waiting for a block' });
      expect(states(waiting({ stale: true }))).toEqual(['done', 'waiting', 'waiting', 'later']);
    });

    it('gives no time when the server gave none', () => {
      expect(view(waiting({ stale: true, checkedAt: undefined }))).toMatchObject({ stale: true, checkedAt: null });
    });

    it('is not said of a transaction that is in a block', () => {
      expect(view(inBlock({ live: { firstSeenAt: SEEN, instantLock: 'locked', stale: true } })).stale).toBe(false);
    });
  });

  describe('once a block holds a transaction the explorer followed', () => {
    const live = { firstSeenAt: SEEN, instantLock: 'locked' };

    it('leaves the heading to the confirmations and links the block', () => {
      const tx = inBlock({ live, chainLocked: true });

      expect(view(tx).headline).toBeNull();
      expect(states(tx)).toEqual(['done', 'done', 'done', 'done']);
      expect(steps(tx).block).toMatchObject({ detail: 'Block #191,300', blockHeight: 191_300 });
      expect(steps(tx).chainlock.detail).toBe('Final');
    });

    it('waits for the ChainLock while the server says the block has none', () => {
      const tx = inBlock({ live, chainLocked: false });

      expect(states(tx)).toEqual(['done', 'done', 'done', 'waiting']);
      expect(steps(tx).chainlock.detail).toBe('Awaiting ChainLock');
    });

    it('says "not known" of the ChainLock when the server does not say', () => {
      for (const chainLocked of [undefined, null, 'true', 1]) {
        expect(steps(inBlock({ live, chainLocked })).chainlock, String(chainLocked)).toMatchObject({ state: 'unknown', detail: 'Not known' });
      }
    });

    it('says "no lock seen", not "no lock yet", of a transaction that got none while it waited', () => {
      expect(steps(inBlock({ live: { firstSeenAt: SEEN, instantLock: 'none-seen' } })).instantsend).toMatchObject({ state: 'unknown', detail: 'No lock seen' });
    });

    it('stops at the block step when that block was replaced, and says nothing of its ChainLock', () => {
      const tx = inBlock({ live, chainLocked: true, replaced: true });

      expect(states(tx)).toEqual(['done', 'done', 'stopped', 'unknown']);
      expect(steps(tx).block).toMatchObject({ detail: 'Its block was replaced' });
      expect(steps(tx).block).not.toHaveProperty('blockHeight');
    });
  });
});

describe('a "not found" answer for the transaction on screen', () => {
  it('marks a transaction that was in a block as replaced', () => {
    expect(afterNotFound(inBlock({ chainLocked: true }), notFound('not-known'))).toMatchObject({ replaced: true, blockheight: 191_300 });
  });

  it('does not call a waiting transaction replaced: the node has it no more', () => {
    const after = afterNotFound(waiting(), notFound('not-known'));

    expect(after).not.toHaveProperty('replaced');
    expect(after).toMatchObject({ pending: true, live: { state: 'left-mempool', firstSeenAt: SEEN, stale: false } });
  });

  it('keeps the last state as old when the node could not be asked, or the server does not say', () => {
    for (const error of [notFound('unavailable'), notFound(), notFound('gone')]) {
      const after = afterNotFound(waiting({ instantLock: 'locked' }), error);
      expect(after).not.toHaveProperty('replaced');
      expect(after).toMatchObject({ pending: true, live: { state: 'mempool', instantLock: 'locked', stale: true } });
    }
  });

  it('reads what the answer says of the node, and nothing else', () => {
    expect(notFoundNode(notFound('not-known'))).toBe('not-known');
    expect(notFoundNode(notFound('unavailable'))).toBe('unavailable');
    expect(notFoundNode(notFound())).toBeNull();
    expect(notFoundNode(notFound('mempool'))).toBeNull();
    expect(notFoundNode(new Error('Network Error'))).toBeNull();
    expect(notFoundNode(undefined)).toBeNull();
  });
});

describe('a transaction that arrives without its inputs and outputs', () => {
  it('is told from one that has them, also when both lists are empty', () => {
    expect(hasInputsAndOutputs(waiting() as never)).toBe(false);
    expect(hasInputsAndOutputs(waiting({}, { vin: [] }) as never)).toBe(false);
    expect(hasInputsAndOutputs(waiting({}, { vin: [], vout: [] }) as never)).toBe(true);
  });
});
