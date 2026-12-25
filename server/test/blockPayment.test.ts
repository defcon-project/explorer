import { matchPayment, parseBlockPayments, type CoinbaseOutput, type NodeBlockPayment } from '../src/domain/payments/blockPayment';

const PRO_TX = 'a1'.repeat(32);
const OWNER = { address: 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ', script: '76a914aa88ac' };
const OPERATOR = { address: 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf', script: '76a914bb88ac' };
const block = (payees: Array<{ address: string; script: string; amount: number }>, proTxHash = PRO_TX): NodeBlockPayment => ({
  height: 191_232, blockhash: 'b2'.repeat(32), masternodes: [{ proTxHash, payees }],
});
const output = (n: number, amountSat: bigint, script: string): CoinbaseOutput => ({ n, amountSat, script });
/** A coinbase begins with an empty output worth nothing. */
const MARKER = output(0, 0n, '');

describe('which masternode a block paid', () => {
  it('is the one the node names, when the coinbase pays its payee to the satoshi', () => {
    expect(matchPayment(block([{ ...OWNER, amount: 500_000_000_000 }]), [MARKER, output(1, 500_000_000_000n, OWNER.script)])).toEqual({
      proTxHash: PRO_TX, outputs: [{ n: 1, address: OWNER.address, amountSat: 500_000_000_000n }],
    });
  });

  it('counts the operator\'s share with it', () => {
    const matched = matchPayment(
      block([{ ...OWNER, amount: 475_000_000_000 }, { ...OPERATOR, amount: 25_000_000_000 }]),
      [MARKER, output(1, 25_000_000_000n, OPERATOR.script), output(2, 475_000_000_000n, OWNER.script)],
    );
    expect(matched?.outputs).toEqual([
      { n: 2, address: OWNER.address, amountSat: 475_000_000_000n }, { n: 1, address: OPERATOR.address, amountSat: 25_000_000_000n },
    ]);
  });

  it('uses no output twice: two equal shares need two outputs', () => {
    const halves = block([{ ...OWNER, amount: 250_000_000_000 }, { ...OWNER, amount: 250_000_000_000 }]);
    const half = (n: number) => output(n, 250_000_000_000n, OWNER.script);
    expect(matchPayment(halves, [MARKER, half(1), half(2)])?.outputs.map(({ n }) => n)).toEqual([1, 2]);
    expect(matchPayment(halves, [MARKER, half(1)])).toBeNull();
  });

  it.each([
    ['the amount differs by one satoshi', block([{ ...OWNER, amount: 500_000_000_000 }]), [output(1, 499_999_999_999n, OWNER.script)]],
    ['another script got the amount', block([{ ...OWNER, amount: 500_000_000_000 }]), [output(1, 500_000_000_000n, OPERATOR.script)]],
    ['one of two payees is missing', block([{ ...OWNER, amount: 475_000_000_000 }, { ...OPERATOR, amount: 25_000_000_000 }]), [output(1, 475_000_000_000n, OWNER.script)]],
    ['the node names nobody', block([{ ...OWNER, amount: 500_000_000_000 }], ''), [output(1, 500_000_000_000n, OWNER.script)]],
    ['the node names no payee', block([]), [output(1, 500_000_000_000n, OWNER.script)]],
    ['the payee\'s script has no address', block([{ ...OWNER, address: '', amount: 5 }]), [output(1, 5n, OWNER.script)]],
    ['the block paid two masternodes', { ...block([]), masternodes: [...block([{ ...OWNER, amount: 5 }]).masternodes, ...block([{ ...OWNER, amount: 5 }]).masternodes] }, [output(1, 5n, OWNER.script), output(2, 5n, OWNER.script)]],
    ['the coinbase is not there', block([{ ...OWNER, amount: 500_000_000_000 }]), []],
  ])('is not told when %s', (_name, payment, coinbase) => {
    expect(matchPayment(payment, coinbase)).toBeNull();
  });

  it('reads the node\'s answer, and refuses one of another shape', () => {
    const answer = [{ height: 191_232, blockhash: 'b2'.repeat(32), amount: 500_000_000_000, masternodes: [{ proTxHash: PRO_TX, amount: 500_000_000_000, payees: [{ ...OWNER, amount: 500_000_000_000 }] }] }];
    expect(parseBlockPayments(answer)).toEqual([block([{ ...OWNER, amount: 500_000_000_000 }])]);
    expect(parseBlockPayments([])).toEqual([]);
    for (const wrong of [null, {}, [{ height: 1 }], [{ ...answer[0], masternodes: [{ proTxHash: PRO_TX, payees: [{ ...OWNER, amount: '5' }] }] }]]) {
      expect(() => parseBlockPayments(wrong)).toThrow();
    }
  });
});
