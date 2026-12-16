import { Block } from '../src/models/Block';
import { Transaction } from '../src/models/Transaction';
import { summarizeBlocksSince } from '../src/services/blockRoles.service';

const marker = { valueSat: '0', scriptPubKey: { addresses: [], hex: '' } };
const coinstake = (txid: string, staker: string) => ({
  txid, isCoinbase: false, vin: [{ address: staker }],
  vout: [marker, { valueSat: '1151045000000', scriptPubKey: { addresses: [staker] } }],
});
const query = <T>(value: T) => ({ select: jest.fn().mockReturnThis(), lean: jest.fn().mockResolvedValue(value) });

describe('summarizeBlocksSince: stakers', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('counts the different addresses that staked, not the masternodes the coinbase paid', async () => {
    const blockFind = jest.spyOn(Block, 'find').mockReturnValue(query([
      { txids: ['cb1', 'cs1'] }, { txids: ['cb2', 'cs2'] }, { txids: ['cb3', 'cs3'] }, { txids: ['cb4'] },
    ]) as never);
    const txFind = jest.spyOn(Transaction, 'find').mockReturnValue(query([
      coinstake('cs1', 'DStakerA'), coinstake('cs2', 'DStakerB'), coinstake('cs3', 'DStakerA'),
    ]) as never);

    await expect(summarizeBlocksSince(1_700_000_000)).resolves.toMatchObject({ stakers: 2 });
    expect(blockFind).toHaveBeenCalledWith({ time: { $gte: 1_700_000_000 } });
    expect(txFind).toHaveBeenCalledWith({ txid: { $in: ['cb1', 'cs1', 'cb2', 'cs2', 'cb3', 'cs3', 'cb4'] } });
  });

  /** A coinstake whose first input is `staker` and whose other inputs come from `more`. */
  const gathering = (txid: string, staker: string, ...more: Array<string | undefined>) => ({
    ...coinstake(txid, staker),
    vin: [{ address: staker }, ...more.map((address) => ({ address }))],
  });
  async function stakersOf(txs: unknown[]) {
    jest.spyOn(Block, 'find').mockReturnValue(query(txs.map((_, i) => ({ txids: [`cb${i}`, `cs${i}`] }))) as never);
    jest.spyOn(Transaction, 'find').mockReturnValue(query(txs) as never);
    return (await summarizeBlocksSince(1_700_000_000)).stakers;
  }

  it('counts one wallet when its stake gathers coins from its other addresses', async () => {
    // Core's wallet spends only its own coins in a coinstake, so the addresses of one coinstake belong
    // to one wallet. DStakerA staked block 0 itself and gave a coin to block 1, which DStakerB won.
    await expect(stakersOf([coinstake('cs0', 'DStakerA'), gathering('cs1', 'DStakerB', 'DStakerA', 'DOther')])).resolves.toBe(1);
  });

  it('joins addresses into one wallet across blocks, through any address two stakes share', async () => {
    // Block 1 joins DB with DC, block 2 joins DD with DE; block 3 shows DC and DD in one wallet too.
    await expect(stakersOf([
      gathering('cs0', 'DA', 'DB'), gathering('cs1', 'DC', 'DB'), gathering('cs2', 'DD', 'DE'), gathering('cs3', 'DE', 'DC'),
    ])).resolves.toBe(1);
  });

  it('joins a long chain of stakes, each gathering a coin from the address that won the stake before', async () => {
    const chain = Array.from({ length: 8 }, (_, i) => gathering(`cs${i}`, `D${i + 1}`, `D${i}`));
    await expect(stakersOf(chain)).resolves.toBe(1);
  });

  it('keeps wallets apart that never stake together', async () => {
    await expect(stakersOf([
      gathering('cs0', 'DA', 'DB'), gathering('cs1', 'DB', 'DA'), gathering('cs2', 'DC', 'DD'), coinstake('cs3', 'DE'),
    ])).resolves.toBe(3);
  });

  it('ignores inputs without an address, and never joins the inputs of a transaction that is not a readable coinstake', async () => {
    const notAStake = { txid: 'cs2', isCoinbase: false, vin: [{ address: 'DA' }, { address: 'DB' }], vout: [marker] };
    await expect(stakersOf([gathering('cs0', 'DA', undefined, ''), coinstake('cs1', 'DB'), notAStake])).resolves.toBe(2);
    // Two wallets that both spend an input without an address stay two.
    await expect(stakersOf([gathering('cs0', 'DA', undefined, ''), gathering('cs1', 'DB', undefined, '')])).resolves.toBe(2);
  });

  it('is unknown, not zero, when no block in the window has a readable coinstake', async () => {
    jest.spyOn(Block, 'find').mockReturnValue(query([{ txids: ['cb1', 'tx1'] }]) as never);
    jest.spyOn(Transaction, 'find').mockReturnValue(query([
      { txid: 'tx1', isCoinbase: false, vin: [{ address: 'DA' }, { address: 'DB' }], vout: [marker] },
    ]) as never);

    expect((await summarizeBlocksSince(1_700_000_000)).stakers).toBeUndefined();
  });

  it('does not query transactions when no block is in the window', async () => {
    jest.spyOn(Block, 'find').mockReturnValue(query([]) as never);
    const txFind = jest.spyOn(Transaction, 'find');

    expect((await summarizeBlocksSince(1_700_000_000)).stakers).toBeUndefined();
    expect(txFind).not.toHaveBeenCalled();
  });
});

describe('summarizeBlocksSince: what ordinary transactions paid', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const reward = (txid: string, out: string) => ({
    txid, isCoinbase: true, vin: [{}], totalValueOutSat: out, vout: [marker, { valueSat: out, scriptPubKey: { addresses: ['DNode'], hex: '76' } }],
  });
  const stake = (txid: string, out: string) => ({ ...coinstake(txid, 'DStakerA'), totalValueOutSat: out });
  const payment = (txid: string, out: string) => ({
    txid, isCoinbase: false, vin: [{ address: 'DA' }], totalValueOutSat: out, vout: [{ valueSat: out, scriptPubKey: { addresses: ['DB'], hex: '76' } }],
  });
  async function transferSat(blocks: unknown[], txs: unknown[]) {
    jest.spyOn(Block, 'find').mockReturnValue(query(blocks) as never);
    jest.spyOn(Transaction, 'find').mockReturnValue(query(txs) as never);
    return (await summarizeBlocksSince(1_700_000_000)).transferSat;
  }

  it('is the total of each block without its reward and its stake, to the satoshi', async () => {
    await expect(transferSat(
      [{ txids: ['cb1', 'cs1'], totalValueOutSat: '900719925474099312' }, { txids: ['cb2', 'cs2'], totalValueOutSat: '1500' }],
      [reward('cb1', '1000'), stake('cs1', '900719925474098305'), reward('cb2', '1000'), stake('cs2', '500')],
    )).resolves.toBe(7n);
  });

  it('keeps the second transaction of a mined block, which is a payment and not a stake', async () => {
    await expect(transferSat(
      [{ txids: ['cb1', 'tx1'], totalValueOutSat: '1300' }, { txids: ['cb2'], totalValueOutSat: '1000' }],
      [reward('cb1', '1000'), payment('tx1', '300'), reward('cb2', '1000')],
    )).resolves.toBe(300n);
  });

  it('leaves out a stake that gathers coins from several addresses', async () => {
    const shared = { ...stake('cs1', '500'), vin: [{ address: 'DA' }, { address: 'DB' }] };
    await expect(transferSat([{ txids: ['cb1', 'cs1'], totalValueOutSat: '1800' }], [reward('cb1', '1000'), shared])).resolves.toBe(300n);
  });

  it('is zero when the day has no block', async () => {
    await expect(transferSat([], [])).resolves.toBe(0n);
  });

  it.each([
    ['the coinbase is not indexed', { txids: ['cb1', 'cs1'], totalValueOutSat: '1800' }, [stake('cs1', '500')]],
    ['the second transaction is not indexed', { txids: ['cb1', 'cs1'], totalValueOutSat: '1800' }, [reward('cb1', '1000')]],
    ['the first transaction is not a coinbase', { txids: ['tx1', 'cs1'], totalValueOutSat: '1800' }, [payment('tx1', '1000'), stake('cs1', '500')]],
    ['the block has no total', { txids: ['cb1', 'cs1'] }, [reward('cb1', '1000'), stake('cs1', '500')]],
    ['the stake has no total', { txids: ['cb1', 'cs1'], totalValueOutSat: '1800' }, [reward('cb1', '1000'), coinstake('cs1', 'DStakerA')]],
    ['the block has no transaction list', { totalValueOutSat: '1800' }, []],
    ['the reward and the stake exceed the block', { txids: ['cb1', 'cs1'], totalValueOutSat: '1400' }, [reward('cb1', '1000'), stake('cs1', '500')]],
    ['the script of the second transaction was not stored', { txids: ['cb1', 'cs1'], totalValueOutSat: '1800' },
      [reward('cb1', '1000'), { ...stake('cs1', '500'), vout: [{ valueSat: '0', scriptPubKey: { addresses: [] } }, { valueSat: '500', scriptPubKey: { addresses: ['DStakerA'] } }] }]],
  ])('is unknown for the whole day when in one block %s', async (_case, broken, txs) => {
    const sound = { txids: ['cb9', 'cs9'], totalValueOutSat: '1600' };
    await expect(transferSat([sound, broken], [reward('cb9', '1000'), stake('cs9', '500'), ...txs])).resolves.toBeUndefined();
  });
});
