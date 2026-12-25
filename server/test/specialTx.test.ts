import { specialTxSchema } from '@defcon/shared/dist/contracts';
import { readSpecialTx } from '../src/domain/transactions/specialTx';
import {
  ADDRESS, COLLATERAL, OPERATOR_KEY, PRO_TX, QUORUM_BLOCK,
  coinbase, quorumCommitment, register, revoke, updateRegistrar, updateService,
} from './fixtures/specialTxs';

describe('what a special transaction does, from the node\'s JSON', () => {
  it.each([
    ['a registration', register(), 1, {
      kind: 'register', proTxHash: PRO_TX, service: '203.0.113.7:8192', collateral: { txid: COLLATERAL, vout: 1 },
      operatorKey: OPERATOR_KEY, ownerAddress: ADDRESS.owner, votingAddress: ADDRESS.voting, payoutAddress: ADDRESS.payout, operatorReward: 2.5,
    }],
    ['a service update', updateService(), 2, {
      kind: 'update-service', proTxHash: PRO_TX, service: '203.0.113.8:8192', operatorPayoutAddress: ADDRESS.operator,
    }],
    ['a registration update', updateRegistrar(), 3, {
      kind: 'update-registrar', proTxHash: PRO_TX, operatorKey: OPERATOR_KEY, votingAddress: ADDRESS.voting, payoutAddress: ADDRESS.payout,
    }],
    ['a revocation', revoke(), 4, { kind: 'revoke', proTxHash: PRO_TX, reason: 'compromised-keys' }],
    ['a block reward', coinbase(), 5, { kind: 'coinbase', height: 193_147, chainLockHeight: 193_146 }],
    ['a quorum commitment', quorumCommitment(), 6, {
      kind: 'quorum-commitment', quorumType: 7, quorumHash: QUORUM_BLOCK, members: 60, validMembers: 57, signers: 55,
    }],
  ])('reads %s', (_name, rawTx, txType, special) => {
    const read = readSpecialTx(rawTx);
    // Only the fields named here: nothing else of the payload is passed on.
    expect(read).toEqual({ txType, special });
    expect(specialTxSchema.safeParse(read.special).success).toBe(true);
  });

  it('knows what the payload leaves out: no address yet, no payout address, the collateral in the registration itself', () => {
    const { special } = readSpecialTx(register({ service: '[::]:0', collateralHash: '0'.repeat(64), collateralIndex: 0, payoutAddress: undefined, operatorReward: 0 }));
    expect(special).toMatchObject({ service: null, collateral: { txid: PRO_TX, vout: 0 }, payoutAddress: null, operatorReward: 0 });
    expect(readSpecialTx(updateService({ service: '[::]:0', operatorPayoutAddress: undefined })).special).toMatchObject({ service: null, operatorPayoutAddress: null });
    expect(readSpecialTx(updateService({ service: '[2001:db8::1]:8192' })).special).toMatchObject({ service: '[2001:db8::1]:8192' });
  });

  it.each([
    [0, 'not-given'], [1, 'end-of-service'], [2, 'compromised-keys'], [3, 'change-of-keys'],
  ])('names the reason of a revocation: %d is %s', (reason, name) => {
    expect(readSpecialTx(revoke({ reason })).special).toMatchObject({ reason: name });
  });

  it('finds the block of the ChainLock a block reward carries, and none where there is none', () => {
    const chainLock = (payload: Record<string, unknown>) => (readSpecialTx(coinbase(payload)).special as { chainLockHeight: number | null }).chainLockHeight;
    // The distance counts from the block before: 0 is that very block.
    expect(chainLock({ bestCLHeightDiff: 4 })).toBe(193_142);
    expect(chainLock({ bestCLHeightDiff: 0, bestCLSignature: '0'.repeat(192) })).toBeNull();
    expect(chainLock({ version: 2, bestCLHeightDiff: undefined, bestCLSignature: undefined })).toBeNull();
  });

  it('keeps an empty commitment and a kind of quorum it does not know', () => {
    expect(readSpecialTx(quorumCommitment({ signersCount: 0, validMembersCount: 0 })).special).toMatchObject({ signers: 0, validMembers: 0 });
    expect(readSpecialTx(quorumCommitment({ llmqType: 107 })).special).toMatchObject({ quorumType: 107, members: null });
  });

  it('gives only the type of an ordinary transaction, and of a type it does not explain', () => {
    expect(readSpecialTx({ ...updateService(), type: 0 })).toEqual({ txType: 0 });
    expect(readSpecialTx({ ...updateService(), type: 10, poseServiceTx: { version: 1 } })).toEqual({ txType: 10 });
  });

  it.each([
    ['without its payload', { ...register(), proRegTx: undefined }, 1],
    ['with the payload of another type', { ...revoke(), type: 2 }, 2],
    ['with a payload that is not an object', { ...revoke(), proUpRevTx: 'x' }, 4],
    ['with a damaged hash', revoke({ proTxHash: 'xyz' }), 4],
    ['with an unknown reason', revoke({ reason: 9 }), 4],
    ['with a commitment that is not there', { ...quorumCommitment(), qcTx: { version: 1 } }, 6],
    ['with a count that is not a number', quorumCommitment({ signersCount: '55' }), 6],
  ])('explains nothing of a special transaction %s', (_name, rawTx, txType) => {
    expect(readSpecialTx(rawTx)).toEqual({ txType });
  });

  it.each([[null], ['tx'], [{}], [{ type: '6' }], [{ type: -1 }], [{ type: 1.5 }]])('says nothing of an answer without a type: %j', (rawTx) => {
    expect(readSpecialTx(rawTx)).toEqual({});
  });
});
