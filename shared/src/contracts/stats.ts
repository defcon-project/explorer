import { z } from 'zod';
import { apiSuccessSchema } from './api';

const nonNegativeNumber = z.number().finite().nonnegative();
const nonNegativeInteger = z.number().int().nonnegative();

export const statsDataSchema = z.object({
  blockHeight: nonNegativeInteger,
  lastBlockTime: nonNegativeInteger.nullable(),
  difficulty: nonNegativeNumber,
  hashrate: nonNegativeNumber,
  connections: nonNegativeInteger,
  mempool: z.object({
    size: nonNegativeInteger,
    bytes: nonNegativeInteger,
  }),
  supply: z.object({
    circulating: nonNegativeNumber.describe('What was issued, less what was burned, in DFCN.'),
    max: nonNegativeNumber.nullable(),
    burned: nonNegativeNumber.optional().describe('What was burned in blocks, in DFCN: already taken off `circulating`. See GET /api/burn.'),
  }),
  blockReward: nonNegativeNumber,
  stakingReward: nonNegativeNumber,
  avgBlockTime: nonNegativeNumber,
  txCount24h: nonNegativeInteger,
  blockCount24h: nonNegativeInteger
    .optional()
    .describe('Blocks of the last 24 hours, to the second: the same window as txCount24h.'),
  totalValueTransferred24h: nonNegativeNumber.describe(
    'Every output of the last 24 hours in DFCN. Includes block rewards and the staked coins that return to the staker, so it is not the amount transferred; see transferValue24h.'
  ),
  transferValue24h: nonNegativeNumber
    .optional()
    .describe(
      'Outputs of ordinary transactions of the last 24 hours in DFCN, change included; block rewards and stakes are left out. Absent when the reward or the stake of a block is not known.'
    ),
  txCount30d: nonNegativeInteger,
  avgTxPerBlock30d: nonNegativeNumber.describe('Transactions per block over the 30 days of txTrend30d.'),
  txTrend30d: z.array(
    z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      count: nonNegativeInteger,
    })
  ),
  flow24h: z.array(
    z.object({
      hour: z.string().datetime(),
      blocks: nonNegativeInteger,
      txs: nonNegativeInteger,
    })
  ),
  newAddresses24h: nonNegativeInteger,
  newAddresses7d: nonNegativeInteger,
  totalTransactions: nonNegativeInteger,
  totalAddresses: nonNegativeInteger,
  masternodes: nonNegativeInteger.optional(),
  stakingWallets: nonNegativeInteger.optional(),
});

export const statsApiResponseSchema = apiSuccessSchema(statsDataSchema);

export type StatsDataContract = z.infer<typeof statsDataSchema>;
export type StatsApiResponse = z.infer<typeof statsApiResponseSchema>;

