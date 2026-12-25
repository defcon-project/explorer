import type { MasternodeHistoryContract, SpecialTxContract } from '@defcon/shared';
import { chainEntries, eventEntry, hasGap, sortTimeline } from '../../client/src/pages/masternodes/nodeTimeline';
import { readSpecialTx } from '../src/domain/transactions/specialTx';
import { ADDRESS, PRO_TX, hex64, register, revoke, updateRegistrar, updateService } from './fixtures/specialTxs';

const special = (rawTx: unknown) => readSpecialTx(rawTx).special as SpecialTxContract;
const NEW_KEY = `9e${'cd'.repeat(47)}`;

/** A history whose changes are given oldest first, one block apart from height 1 001 on. */
function historyOf(changes: unknown[], overrides: Partial<MasternodeHistoryContract> = {}): MasternodeHistoryContract {
  return {
    proTxHash: PRO_TX,
    registration: { txid: PRO_TX, height: 1_000, time: 1_000_000, special: special(register()) },
    changes: changes.map((rawTx, index) => ({ txid: hex64(`change-${index}`), height: 1_001 + index, time: 1_000_150 + index * 150, special: special(rawTx) })).reverse(),
    recordedFromHeight: 900,
    ...overrides,
  };
}
/** Oldest first, in the order the tests give the changes. */
const entriesOf = (history: MasternodeHistoryContract) => chainEntries(history).reverse();
const titles = (history: MasternodeHistoryContract) => entriesOf(history).map((entry) => entry.title);
const labels = (history: MasternodeHistoryContract, index: number) => entriesOf(history)[index].details.map(({ label }) => label);

describe('the timeline of a masternode', () => {
  it('starts with the registration, linked to its transaction and block', () => {
    const [registered] = chainEntries(historyOf([]));
    expect(registered).toMatchObject({ title: 'Registered', height: 1_000, txid: PRO_TX, timeMs: 1_000_000_000, recovered: null });
    expect(registered.details).toEqual([
      { label: 'Network address', text: '203.0.113.7:8192' },
      { label: 'Payout address', text: 'DGK3yNxxed...2NmFC8FUGZ', href: `/address/${ADDRESS.payout}`, full: ADDRESS.payout },
    ]);
  });

  it('names only what a registration update changed, although the transaction names everything', () => {
    const history = historyOf([
      updateRegistrar({ payoutAddress: ADDRESS.operator }),
      updateRegistrar({ payoutAddress: ADDRESS.operator, votingAddress: ADDRESS.owner, pubKeyOperator: NEW_KEY }),
      updateRegistrar({ payoutAddress: ADDRESS.operator, votingAddress: ADDRESS.owner, pubKeyOperator: NEW_KEY }),
      updateRegistrar({ payoutAddress: undefined, votingAddress: ADDRESS.voting, pubKeyOperator: NEW_KEY }),
    ]);
    expect(titles(history).slice(1)).toEqual([
      'Payout address changed', 'Voting address and operator key changed', 'Registration update without a change', 'Payout address and voting address changed',
    ]);
    expect(labels(history, 1)).toEqual(['Payout address']);
    expect(labels(history, 2)).toEqual(['Voting address', 'Operator key']);
    expect(entriesOf(history)[4].details[0]).toEqual({ label: 'Payout address', text: 'None' });
  });

  it('does not say "changed" when the settings before are not known', () => {
    // The registration is older than what the explorer keeps: an update in between may be missing.
    const gap = historyOf([updateRegistrar(), updateRegistrar({ payoutAddress: ADDRESS.operator })], { recordedFromHeight: 1_001 });
    expect(hasGap(gap)).toBe(true);
    expect(titles(gap)).toEqual(['Registered', 'Registration update', 'Payout address changed']);
    expect(labels(gap, 1)).toEqual(['Payout address', 'Voting address', 'Operator key']);

    // The same when the registration's own settings cannot be read, or were kept without the operator key.
    const unread = historyOf([updateRegistrar()]);
    unread.registration.special = null;
    expect(titles(unread)).toEqual(['Registered', 'Registration update']);
    const { operatorKey: _key, ...withoutKey } = special(register()) as Extract<SpecialTxContract, { kind: 'register' }>;
    const older = historyOf([updateRegistrar()]);
    older.registration.special = withoutKey;
    expect(titles(older)).toEqual(['Registered', 'Registration update']);
  });

  it('tells a new network address from a service update that keeps it, also after what clears it', () => {
    const same = { service: '203.0.113.7:8192' };
    expect(titles(historyOf([updateService(same), updateService(), updateService()])).slice(1)).toEqual([
      'Service update, same network address', 'Network address set', 'Service update, same network address',
    ]);
    // A revocation and a new operator key clear the address: the old one is set again.
    expect(titles(historyOf([revoke(), updateService(same)])).slice(1)).toEqual(['Given up by its operator', 'Network address set']);
    expect(titles(historyOf([revoke(), updateRegistrar(), updateService(same)])).slice(1)).toEqual([
      'Given up by its operator', 'Operator key changed', 'Network address set',
    ]);
    expect(titles(historyOf([updateRegistrar({ pubKeyOperator: NEW_KEY }), updateService(same)])).slice(1)).toEqual(['Operator key changed', 'Network address set']);
    expect(entriesOf(historyOf([revoke()]))[1].details).toEqual([{ label: 'Reason', text: 'Compromised keys' }]);
  });

  it('names the operator\'s payout address where a service update sets one', () => {
    const history = historyOf([updateService({ operatorPayoutAddress: ADDRESS.operator }), updateService({ operatorPayoutAddress: undefined })]);
    expect(entriesOf(history)[1].details[1]).toEqual({
      label: 'Operator payout address', text: 'DKgo69ycax...FvyRvvq8Hf', href: `/address/${ADDRESS.operator}`, full: ADDRESS.operator,
    });
    expect(labels(history, 2)).toEqual(['Network address']);
  });

  it('keeps two changes of one block in their order: the later one first, measured against the earlier', () => {
    const history = historyOf([updateRegistrar({ payoutAddress: ADDRESS.operator }), updateRegistrar({ payoutAddress: ADDRESS.operator, votingAddress: ADDRESS.owner })]);
    for (const change of history.changes) Object.assign(change, { height: 1_001, time: 1_000_150 });
    expect(sortTimeline(chainEntries(history)).map(({ title }) => title)).toEqual(['Voting address changed', 'Payout address changed', 'Registered']);
  });

  it('knows whether a change can be missing between the registration and the first kept block', () => {
    expect(hasGap(historyOf([], { recordedFromHeight: 1_000 }))).toBe(false);
    expect(hasGap(historyOf([], { recordedFromHeight: 1_001 }))).toBe(true);
    expect(hasGap(historyOf([], { recordedFromHeight: null }))).toBe(true);
    const unknown = historyOf([]);
    unknown.registration.height = null;
    expect(hasGap(unknown)).toBe(true);
  });

  it('puts what the explorer recorded among the transactions, newest first, and what has no time last', () => {
    const event = { _id: 'e1', detectedAt: new Date(1_000_200_000).toISOString(), poseBanHeight: 1_001, recoveredAt: new Date(1_000_900_000).toISOString(), recoveredHeight: 1_006 } as never;
    const entries = sortTimeline([...chainEntries(historyOf([updateService(), updateService()], { registration: { txid: PRO_TX, height: 5, time: null, special: null } })), eventEntry(event, 'PoSe ban', 0)]);
    expect(entries.map((entry) => entry.height)).toEqual([1_002, 1_001, 1_001, 5]);
    expect(entries[1]).toMatchObject({ title: 'PoSe ban', txid: null, recovered: { timeMs: 1_000_900_000, height: 1_006 } });
    expect(eventEntry({ detectedAt: 'x', poseBanHeight: 0 } as never, 'Enabled', 3)).toMatchObject({ key: 'x-3', timeMs: null, height: null, recovered: null });
  });
});
