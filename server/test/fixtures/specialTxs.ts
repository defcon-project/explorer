/**
 * One transaction of each special type, in the shape DeFCoN Core v23.1.1 gives it (`TxToUniv` in
 * src/core_write.cpp, and the `ToJson` of each payload). The values are made up.
 */
export const hex64 = (label: string) => Buffer.from(label).toString('hex').padStart(64, '0');

export const PRO_TX = hex64('registration');
export const COLLATERAL = hex64('collateral');
export const QUORUM_BLOCK = hex64('quorum-block');
export const ADDRESS = {
  owner: 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj',
  voting: 'D8e1nUDayNHvXSYZPv1QECNcSgCxgsXw9d',
  payout: 'DGK3yNxxedc2pvaPPwTbVBey2NmFC8FUGZ',
  operator: 'DKgo69ycaxuut3QxaTSfyqbkFvyRvvq8Hf',
};
export const OPERATOR_KEY = `8f${'ab'.repeat(47)}`;
const NO_HASH = '0'.repeat(64);

const base = (label: string, type: number) => ({
  txid: hex64(label), version: 3, type, size: 300, locktime: 0, vin: [] as unknown[], vout: [] as unknown[],
  extraPayloadSize: 10, extraPayload: '00',
});

export const register = (payload: Record<string, unknown> = {}) => ({
  ...base('registration', 1),
  proRegTx: {
    version: 2, type: 0, collateralHash: COLLATERAL, collateralIndex: 1, service: '203.0.113.7:8192',
    ownerAddress: ADDRESS.owner, votingAddress: ADDRESS.voting, payoutAddress: ADDRESS.payout,
    pubKeyOperator: OPERATOR_KEY, operatorReward: 2.5, inputsHash: NO_HASH, ...payload,
  },
});

export const updateService = (payload: Record<string, unknown> = {}) => ({
  ...base('service', 2),
  proUpServTx: { version: 2, type: 0, proTxHash: PRO_TX, service: '203.0.113.8:8192', operatorPayoutAddress: ADDRESS.operator, inputsHash: NO_HASH, ...payload },
});

export const updateRegistrar = (payload: Record<string, unknown> = {}) => ({
  ...base('registrar', 3),
  proUpRegTx: { version: 2, proTxHash: PRO_TX, votingAddress: ADDRESS.voting, payoutAddress: ADDRESS.payout, pubKeyOperator: OPERATOR_KEY, inputsHash: NO_HASH, ...payload },
});

export const revoke = (payload: Record<string, unknown> = {}) => ({
  ...base('revoke', 4),
  proUpRevTx: { version: 2, proTxHash: PRO_TX, reason: 2, inputsHash: NO_HASH, ...payload },
});

export const coinbase = (payload: Record<string, unknown> = {}) => ({
  ...base('coinbase', 5),
  vin: [{ coinbase: '03aa0d02', sequence: 4294967295 }],
  cbTx: {
    version: 3, height: 193_147, merkleRootMNList: hex64('mnlist'), merkleRootQuorums: hex64('quorums'),
    bestCLHeightDiff: 0, bestCLSignature: `a1${'cd'.repeat(95)}`, creditPoolBalance: 0, ...payload,
  },
});

export const quorumCommitment = (commitment: Record<string, unknown> = {}) => ({
  ...base('quorum', 6),
  qcTx: {
    version: 1, height: 193_139,
    commitment: {
      version: 3, llmqType: 7, quorumHash: QUORUM_BLOCK, quorumIndex: 0, signersCount: 55, signers: 'ff', validMembersCount: 57, validMembers: 'ff',
      quorumPublicKey: 'aa', quorumVvecHash: hex64('vvec'), quorumSig: 'bb', membersSig: 'cc', ...commitment,
    },
  },
});
