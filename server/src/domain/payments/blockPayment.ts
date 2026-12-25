import { z } from 'zod';

/**
 * Which masternode a block paid, from two sources that have to agree: what DeFCoN Core says the block
 * owed (`masternode payments`, v23.1.1), and what the block's coinbase really pays.
 */

const payeeSchema = z.object({
  address: z.string(),
  script: z.string().regex(/^[0-9a-f]+$/),
  amount: z.number().int().positive(),
});
const blockSchema = z.object({
  height: z.number().int().nonnegative(),
  blockhash: z.string().regex(/^[0-9a-f]{64}$/),
  // The hash is empty when the masternode list had nobody to pay.
  masternodes: z.array(z.object({ proTxHash: z.string(), payees: z.array(payeeSchema) })),
});

export type NodeBlockPayment = z.infer<typeof blockSchema>;

/** Reads the answer of `masternode payments`; throws when it is not a list of blocks. */
export function parseBlockPayments(answer: unknown): NodeBlockPayment[] {
  return z.array(blockSchema).parse(answer);
}

/** An output of the coinbase as the explorer stores it. */
export interface CoinbaseOutput {
  n: number;
  amountSat: bigint;
  script: string;
}

export interface MatchedPayment {
  proTxHash: string;
  outputs: Array<{ n: number; address: string; amountSat: bigint }>;
}

/**
 * The masternode the block paid, with the outputs that paid it. Each payee has to be found in the
 * coinbase by its script and its exact amount, and no output is used twice. Null when anything is
 * missing: the payment then stays what the chain shows by itself, a payment to an address.
 */
export function matchPayment({ masternodes }: NodeBlockPayment, coinbase: readonly CoinbaseOutput[]): MatchedPayment | null {
  if (masternodes.length !== 1) return null;
  const [{ proTxHash, payees }] = masternodes;
  if (!/^[0-9a-f]{64}$/.test(proTxHash) || payees.length === 0) return null;

  const left = [...coinbase];
  const outputs: MatchedPayment['outputs'] = [];
  for (const payee of payees) {
    const index = left.findIndex((output) => output.script === payee.script && output.amountSat === BigInt(payee.amount));
    if (index < 0 || !payee.address) return null;
    const [output] = left.splice(index, 1);
    outputs.push({ n: output.n, address: payee.address, amountSat: output.amountSat });
  }
  return { proTxHash, outputs };
}
