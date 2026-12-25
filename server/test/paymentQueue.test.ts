import { buildPaymentQueue, parseRegistrations, type Registration } from '../src/domain/payments/paymentQueue';

// The order in which DeFCoN Core v23.1.1 pays masternodes (deterministicmns.cpp, CompareByLastPaid),
// rebuilt from `protx list registered`. The list is as of block 1000, so the first in line is paid in 1001.
const HEIGHT = 1_000;
const hash = (name: string) => name.padStart(64, '0');

function registration(name: string, state: Partial<Registration> = {}): Registration {
  return {
    proTxHash: hash(name), type: 'Regular', registeredHeight: 100, lastPaidHeight: 900, revivedHeight: -1,
    banned: false, suspended: false, ...state,
  };
}

const heightOf = (queue: ReturnType<typeof buildPaymentQueue>, name: string) =>
  queue.entries.find((entry) => entry.proTxHash === hash(name));

describe('masternode payment order', () => {
  it('pays the node first that has waited longest since its last payment', () => {
    const queue = buildPaymentQueue([
      registration('a', { lastPaidHeight: 990 }),
      registration('b', { lastPaidHeight: 950 }),
      registration('c', { lastPaidHeight: 970 }),
    ], HEIGHT);

    expect(queue.queueLength).toBe(3);
    expect(heightOf(queue, 'b')).toMatchObject({ state: 'queued', lastPaidHeight: 950, nextHeight: 1_001 });
    expect(heightOf(queue, 'c')).toMatchObject({ nextHeight: 1_002 });
    expect(heightOf(queue, 'a')).toMatchObject({ nextHeight: 1_003 });
  });

  it('counts a return from a ban as if the node had been paid then, when it is the later of the two', () => {
    const queue = buildPaymentQueue([
      registration('a', { lastPaidHeight: 910, revivedHeight: 995 }),
      registration('b', { lastPaidHeight: 980, revivedHeight: 400 }),
    ], HEIGHT);

    expect(heightOf(queue, 'b')).toMatchObject({ nextHeight: 1_001 });
    expect(heightOf(queue, 'a')).toMatchObject({ nextHeight: 1_002, lastPaidHeight: 910 });
  });

  it('counts a node that was never paid from its registration', () => {
    const queue = buildPaymentQueue([
      registration('a', { lastPaidHeight: 0, registeredHeight: 960 }),
      registration('b', { lastPaidHeight: 940, registeredHeight: 10 }),
      registration('c', { lastPaidHeight: 980, registeredHeight: 5 }),
    ], HEIGHT);

    expect(['b', 'a', 'c'].map((name) => heightOf(queue, name)?.nextHeight)).toEqual([1_001, 1_002, 1_003]);
    expect(heightOf(queue, 'a')?.lastPaidHeight).toBe(0);
  });

  it('orders nodes of the same height by the bytes of the hash as Core keeps them, last byte first', () => {
    // As text `1…00` comes before `2…00`, but Core compares from the end of the printed hash.
    const low = `2${'0'.repeat(63)}`;
    const high = `1${'0'.repeat(61)}01`;
    const queue = buildPaymentQueue([
      { ...registration('x', { lastPaidHeight: 900 }), proTxHash: high },
      { ...registration('y', { lastPaidHeight: 900 }), proTxHash: low },
    ], HEIGHT);

    expect(queue.entries.find((entry) => entry.proTxHash === low)?.nextHeight).toBe(1_001);
    expect(queue.entries.find((entry) => entry.proTxHash === high)?.nextHeight).toBe(1_002);
  });

  it('gives a banned or suspended node no place, and the others move up', () => {
    const queue = buildPaymentQueue([
      registration('a', { lastPaidHeight: 910, banned: true }),
      registration('b', { lastPaidHeight: 920, suspended: true }),
      registration('c', { lastPaidHeight: 930 }),
    ], HEIGHT);

    expect(queue.queueLength).toBe(1);
    expect(heightOf(queue, 'a')).toEqual({ proTxHash: hash('a'), state: 'banned', lastPaidHeight: 910, nextHeight: null });
    expect(heightOf(queue, 'b')).toMatchObject({ state: 'suspended', nextHeight: null });
    expect(heightOf(queue, 'c')).toMatchObject({ state: 'queued', nextHeight: 1_001 });
  });

  it.each([
    ['no last payment', { lastPaidHeight: null }],
    ['no return height', { revivedHeight: null }],
    ['no registration height, never paid', { lastPaidHeight: 0, registeredHeight: null }],
    ['no word on a ban', { banned: null }],
    ['a type with its own payment rule', { type: 'Evo' }],
  ])('names no place for anyone while one node in line cannot be placed: %s', (_name, state) => {
    const queue = buildPaymentQueue([
      registration('a', state as Partial<Registration>),
      registration('b', { lastPaidHeight: 930 }),
      registration('c', { lastPaidHeight: 940, banned: true }),
    ], HEIGHT);

    expect(queue.queueLength).toBeNull();
    expect(heightOf(queue, 'a')).toMatchObject({ state: 'unknown', nextHeight: null });
    expect(heightOf(queue, 'b')).toMatchObject({ state: 'unknown', nextHeight: null, lastPaidHeight: 930 });
    // What is known stays known.
    expect(heightOf(queue, 'c')).toMatchObject({ state: 'banned', nextHeight: null });
  });

  it('a banned node with missing heights does not hold up the others', () => {
    const queue = buildPaymentQueue([
      registration('a', { banned: true, lastPaidHeight: null, revivedHeight: null, type: 'Evo' }),
      registration('b'),
    ], HEIGHT);

    expect(queue.queueLength).toBe(1);
    expect(heightOf(queue, 'b')?.nextHeight).toBe(1_001);
  });
});

describe('reading the registrations from the node', () => {
  const state = { registeredHeight: 100, lastPaidHeight: 900, PoSeRevivedHeight: -1, PoSeBanHeight: -1, dslBanHeight: -1, rewardSuspended: false };
  const item = (overrides: Record<string, unknown> = {}, stateOverrides: Record<string, unknown> = {}) =>
    ({ type: 'Regular', proTxHash: 'AB'.repeat(32), state: { ...state, ...stateOverrides }, ...overrides });

  it('takes what the order needs, with the hash in lower case', () => {
    expect(parseRegistrations([item()])).toEqual([{
      proTxHash: 'ab'.repeat(32), type: 'Regular', registeredHeight: 100, lastPaidHeight: 900, revivedHeight: -1, banned: false, suspended: false,
    }]);
  });

  it('counts either kind of ban, and a suspended reward', () => {
    const [pose, dsl, suspended] = [{ PoSeBanHeight: 950 }, { dslBanHeight: 960 }, { rewardSuspended: true }]
      .map((overrides) => parseRegistrations([item({}, overrides)])[0]);
    expect(pose.banned).toBe(true);
    expect(dsl.banned).toBe(true);
    expect(suspended).toMatchObject({ banned: false, suspended: true });
  });

  it('works with a node that does not know the service bans yet', () => {
    const [read] = parseRegistrations([item({}, { dslBanHeight: undefined, rewardSuspended: undefined })]);
    expect(read).toMatchObject({ banned: false, suspended: false });
  });

  it('keeps a missing or malformed value as unknown, never as a height', () => {
    const [read] = parseRegistrations([item({ type: 7 }, { registeredHeight: undefined, lastPaidHeight: '900', PoSeRevivedHeight: 1.5, PoSeBanHeight: null })]);
    expect(read).toMatchObject({ type: null, registeredHeight: null, lastPaidHeight: null, revivedHeight: null, banned: null });
  });

  it.each([
    ['not a list', { result: [] }],
    ['an empty list', []],
    ['an entry without a hash', [item({ proTxHash: 'xyz' })]],
    ['the same registration twice', [item(), item()]],
  ])('refuses an answer it cannot read: %s', (_name, payload) => {
    expect(() => parseRegistrations(payload)).toThrow();
  });
});
