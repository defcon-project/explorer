import type { SpecialTxContract } from '@defcon/shared';
import { specialTxView } from '../../client/src/components/flow/specialTxModel';
import { readSpecialTx } from '../src/domain/transactions/specialTx';
import {
  ADDRESS, COLLATERAL, OPERATOR_KEY, PRO_TX, QUORUM_BLOCK,
  coinbase, quorumCommitment, register, revoke, updateRegistrar, updateService,
} from './fixtures/specialTxs';

const view = (rawTx: unknown) => specialTxView(readSpecialTx(rawTx).special, (value) => value.toLocaleString('en-US'));
const facts = (rawTx: unknown) => Object.fromEntries(view(rawTx)!.facts.map(({ label, text }) => [label, text]));
const links = (rawTx: unknown) => Object.fromEntries(view(rawTx)!.facts.flatMap(({ label, href }) => (href ? [[label, href]] : [])));

describe('the explanation of a special transaction on its page', () => {
  it('names each kind, except the block reward, which already has its label', () => {
    expect([register(), updateService(), updateRegistrar(), revoke(), quorumCommitment(), coinbase()].map((tx) => view(tx)!.badge)).toEqual([
      'Masternode registration', 'Masternode service update', 'Masternode registration update', 'Masternode revocation', 'Quorum commitment', null,
    ]);
  });

  it('links the masternode, the addresses and the collateral of a registration', () => {
    expect(facts(register())).toMatchObject({ 'Network address': '203.0.113.7:8192', 'Operator\'s share': '2.5% of each payout' });
    // The owner's and the voter's address stand for a key and have no page: they show whole, without a link.
    expect(links(register())).toEqual({ Masternode: `/masternode/${PRO_TX}`, Collateral: `/tx/${COLLATERAL}`, 'Payout address': `/address/${ADDRESS.payout}` });
    expect(facts(register())).toMatchObject({ 'Owner address': ADDRESS.owner, 'Voting address': ADDRESS.voting });
    expect(facts(register()).Collateral).toMatch(/^Output #1 of [0-9a-f]{10}\.\.\.[0-9a-f]{10}$/);
  });

  it('says what a registration leaves open, and does not link it to itself', () => {
    const bare = register({ service: '[::]:0', collateralHash: '0'.repeat(64), collateralIndex: 3, payoutAddress: undefined, operatorReward: 0 });
    expect(facts(bare)).toMatchObject({ 'Network address': 'None', Collateral: 'Output #3 of this transaction', 'Payout address': 'None', 'Operator\'s share': 'None' });
    expect(links(bare)).not.toHaveProperty('Collateral');
    expect(view(bare)!.summary).toContain('out of service until its operator sets one');
    expect(view(register())!.summary).not.toContain('out of service');
  });

  it('gives the new address, keys or reason of the other masternode transactions', () => {
    expect(facts(updateService())).toMatchObject({ 'Network address': '203.0.113.8:8192' });
    expect(links(updateService())['Operator\'s payout address']).toBe(`/address/${ADDRESS.operator}`);
    expect(Object.keys(facts(updateRegistrar()))).toEqual(['Masternode', 'Payout address', 'Voting address', 'Operator key']);
    expect(view(updateRegistrar())!.facts[3]).toMatchObject({ full: OPERATOR_KEY, copy: true });
    expect(facts(revoke())).toMatchObject({ Reason: 'Compromised keys' });
  });

  it('counts the members of a quorum, and does not count those of an empty commitment', () => {
    expect(facts(quorumCommitment())).toMatchObject({ Quorum: 'Q60/41', 'Members that took part': '57 of 60', 'Signed by': '55 of 60' });
    expect(links(quorumCommitment())).toEqual({ 'Members chosen at block': `/block/${QUORUM_BLOCK}` });
    expect(facts(quorumCommitment({ llmqType: 107 }))).toMatchObject({ Quorum: 'Type 107', 'Signed by': '55' });
    expect(facts(quorumCommitment({ llmqType: 2, signersCount: 300 }))).toMatchObject({ Quorum: 'Q400_60', 'Signed by': '300 of 400' });

    const empty = quorumCommitment({ signersCount: 0, validMembersCount: 0 });
    expect(Object.keys(facts(empty))).toEqual(['Quorum', 'Members chosen at block']);
    // Another block of the same round can still bring the key: "not formed" would be too much.
    expect(view(empty)!.summary).toContain('A later block can still bring it');
  });

  it('links the block of the ChainLock a block reward carries', () => {
    expect(facts(coinbase())).toEqual({ 'ChainLock it carries': 'Block #193,146' });
    expect(links(coinbase())).toEqual({ 'ChainLock it carries': '/block/193146' });
    expect(facts(coinbase({ bestCLSignature: '0'.repeat(192) }))).toEqual({ 'ChainLock it carries': 'None' });
  });

  it('explains nothing without the information, and nothing of a kind it does not know', () => {
    const format = String;
    expect(specialTxView(undefined, format)).toBeNull();
    expect(specialTxView(null, format)).toBeNull();
    expect(specialTxView({ kind: 'asset-lock' } as unknown as SpecialTxContract, format)).toBeNull();
  });
});
