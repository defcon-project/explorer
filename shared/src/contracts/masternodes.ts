import { z } from 'zod';
import { apiSuccessSchema } from './api';
import { masternodeEventSchema } from './pose';

const finiteNumber = z.number().finite();
const integer = z.number().int();
const nullableInteger = integer.nullable();
const providerSourceSchema = z.enum(['tor', 'cache', 'ptr', 'mmdb', 'ipapi', 'tag', 'unknown']);
const nullableText = z.string().nullable();
const isoDateTime = z.string().datetime({ offset: true });

export const masternodeCountrySchema = z.object({
  countryCode: z.string(),
  countryName: z.string(),
  count: integer.nonnegative(),
});

export const masternodeProviderSchema = z.object({
  provider: z.string(),
  count: integer.nonnegative(),
  tagged: integer.nonnegative().optional(),
  auto: integer.nonnegative().optional(),
});

export const masternodeSnapshotMetaSchema = z.object({
  snapshotId: z.string().min(1),
  observedAt: z.string().datetime({ offset: true }),
});

export const masternodeNodeSchema = z
  .object({
    id: z.string().min(1),
    service: z.string(),
    ip: z.string(),
    port: nullableInteger,
    status: z.string(),
    protocol: nullableInteger,
    lastSeen: nullableInteger,
    activeSeconds: nullableInteger,
    isTor: z.boolean(),
    countryCode: z.string(),
    countryName: z.string(),
    proTxHash: z.string().nullable(),
    ownerAddress: z.string().nullable(),
    payoutAddress: z.string().nullable(),
    collateralAddress: z.string().nullable(),
    registeredHeight: nullableInteger,
    registeredAt: nullableInteger,
    poseBanHeight: nullableInteger,
    poseBanAt: nullableInteger,
    collateralAmount: finiteNumber.nullable(),
    provider: z.string(),
    providerSource: providerSourceSchema,
    providerTagCidr: z.string().nullable(),
    providerTagSource: z.string().nullable(),
    providerConfidence: finiteNumber.nullable(),
    providerEvidenceUrl: z.string().nullable(),
    asn: nullableInteger,
    asnOrg: z.string().nullable(),
  })
  // The full unversioned payload includes additional legacy fields. Keep them
  // available while making the fields used by the UI explicit and testable.
  .passthrough();

export const masternodeAnalyticsSchema = z.object({
  activeOverTime: z.array(
    z.object({
      date: z.string(),
      timestamp: finiteNumber,
      active: integer.nonnegative(),
      newCount: integer.nonnegative(),
      removedCount: integer.nonnegative(),
    })
  ),
  newVsRemoved: z.object({
    daily: z.array(
      z.object({
        date: z.string(),
        timestamp: finiteNumber,
        active: integer.nonnegative(),
        newCount: integer.nonnegative(),
        removedCount: integer.nonnegative(),
      })
    ),
    weekly: z.array(
      z.object({
        label: z.string(),
        newCount: integer.nonnegative(),
        removedCount: integer.nonnegative(),
      })
    ),
  }),
});

export const masternodePayloadSchema = masternodeSnapshotMetaSchema.extend({
  total: integer.nonnegative(),
  countries: z.array(masternodeCountrySchema),
  providers: z.array(masternodeProviderSchema),
  nodes: z.array(masternodeNodeSchema),
  analytics: masternodeAnalyticsSchema,
});

export const masternodeSummarySchema = masternodeSnapshotMetaSchema.extend({
  total: integer.nonnegative(),
  enabled: integer.nonnegative(),
  poseBanned: integer.nonnegative(),
  posePenalty: integer.nonnegative(),
  countries: integer.nonnegative(),
  tagged: integer.nonnegative(),
  taggedCoveragePct: finiteNumber,
  enabledPct: finiteNumber,
  topCountry: masternodeCountrySchema.nullable(),
  topProvider: masternodeProviderSchema.nullable(),
});

export const masternodeDistributionSchema = masternodeSnapshotMetaSchema.extend({
  total: integer.nonnegative(),
  countries: z.array(masternodeCountrySchema),
  providers: z.array(masternodeProviderSchema),
});

export const masternodeListItemSchema = masternodeNodeSchema.pick({
  id: true,
  service: true,
  ip: true,
  port: true,
  status: true,
  lastSeen: true,
  countryCode: true,
  countryName: true,
  provider: true,
  providerSource: true,
  providerTagCidr: true,
  providerTagSource: true,
  providerConfidence: true,
  providerEvidenceUrl: true,
  asn: true,
  asnOrg: true,
});

export const masternodeNodesSchema = masternodeSnapshotMetaSchema.extend({
  total: integer.nonnegative(),
  filteredTotal: integer.nonnegative(),
  page: integer.positive(),
  pageSize: integer.positive(),
  pages: integer.positive(),
  sourceCounts: z.object({
    all: integer.nonnegative(),
    tagged: integer.nonnegative(),
    auto: integer.nonnegative(),
  }),
  nodes: z.array(masternodeListItemSchema),
});

/**
 * `GET /api/v1/masternodes/:id`: one node of the snapshot, found by id (collateral outpoint) or
 * proTxHash, with the PoSe and key fields the snapshot node also carries.
 */
export const masternodeDetailSchema = masternodeNodeSchema
  .extend({
    posePenalty: finiteNumber.optional(),
    poseRevivedHeight: nullableInteger.optional(),
    operatorPubkey: z.string().nullable().optional(),
    votingAddress: z.string().nullable().optional(),
  })
  .passthrough();

/** One registration in the payment order: when it was paid last, and which block will pay it. */
export const masternodePaymentEntrySchema = z.object({
  proTxHash: z.string().regex(/^[0-9a-f]{64}$/),
  /**
   * `queued`: in line, with the block that will pay it. `banned` and `suspended`: earns nothing
   * until it is back. `unknown`: the order could not be told from the node's answer.
   */
  state: z.enum(['queued', 'banned', 'suspended', 'unknown']),
  /** The last block that paid it; 0 when none ever did, null when the node did not say. */
  lastPaidHeight: integer.nonnegative().nullable(),
  /** The time of that block, in seconds; null when it is not known. */
  lastPaidAt: integer.nonnegative().nullable(),
  /** The block that will pay it if the list does not change until then; only when `queued`. */
  nextHeight: integer.positive().nullable(),
});

/** `GET /api/v1/masternodes/payment-queue`: the payment order as of block `height`. */
export const masternodePaymentQueueSchema = z.object({
  height: integer.positive(),
  /** The time of that block, in seconds. */
  blockTime: integer.nonnegative(),
  observedAt: isoDateTime,
  /** The pace blocks are expected at. */
  secondsPerBlock: integer.positive(),
  /** What the next block pays its masternode, in DFCN. */
  reward: finiteNumber.nonnegative(),
  /** How many masternodes are in line; null while the order is not known. */
  queueLength: integer.nonnegative().nullable(),
  entries: z.array(masternodePaymentEntrySchema),
});

export const masternodeApiResponseSchema = apiSuccessSchema(masternodePayloadSchema);
export const masternodePaymentQueueApiResponseSchema = apiSuccessSchema(masternodePaymentQueueSchema);
export const masternodeDetailApiResponseSchema = apiSuccessSchema(masternodeDetailSchema);
/**
 * One event as `GET /api/v1/masternodes/:id/events` sends it: the stored document as JSON, so every
 * date is ISO text. Ban and recovery records name their registration (proTxHash); plain status
 * changes carry null there. Kept apart from the shared event schema, which `/events` validates
 * before its dates are turned into text.
 */
export const masternodeNodeEventSchema = masternodeEventSchema
  .extend({
    proTxHash: nullableText.optional(),
    eventType: nullableText.optional(),
    eventStatus: nullableText.optional(),
    poseBanHeight: nullableInteger.optional(),
    detectedHeight: nullableInteger.optional(),
    recoveredAt: isoDateTime.nullable().optional(),
    recoveredHeight: nullableInteger.optional(),
  })
  .passthrough();

/** `GET /api/v1/masternodes/:id/events`: the stored events of one node id, newest first. */
export const masternodeNodeEventsApiResponseSchema = apiSuccessSchema(z.array(masternodeNodeEventSchema));
export const masternodeSummaryApiResponseSchema = apiSuccessSchema(masternodeSummarySchema);
export const masternodeDistributionApiResponseSchema = apiSuccessSchema(masternodeDistributionSchema);
export const masternodeNodesApiResponseSchema = apiSuccessSchema(masternodeNodesSchema);

export type MasternodeCountryContract = z.infer<typeof masternodeCountrySchema>;
export type MasternodeProviderContract = z.infer<typeof masternodeProviderSchema>;
export type MasternodeNodeContract = z.infer<typeof masternodeNodeSchema>;
export type MasternodeDetailContract = z.infer<typeof masternodeDetailSchema>;
export type MasternodeNodeEventContract = z.infer<typeof masternodeNodeEventSchema>;
export type MasternodePaymentEntryContract = z.infer<typeof masternodePaymentEntrySchema>;
export type MasternodePaymentQueueContract = z.infer<typeof masternodePaymentQueueSchema>;
export type MasternodeAnalyticsContract = z.infer<typeof masternodeAnalyticsSchema>;
export type MasternodePayloadContract = z.infer<typeof masternodePayloadSchema>;
export type MasternodeSummaryContract = z.infer<typeof masternodeSummarySchema>;
export type MasternodeDistributionContract = z.infer<typeof masternodeDistributionSchema>;
export type MasternodeListItemContract = z.infer<typeof masternodeListItemSchema>;
export type MasternodeNodesContract = z.infer<typeof masternodeNodesSchema>;
export type MasternodeApiResponse = z.infer<typeof masternodeApiResponseSchema>;
export type MasternodeSummaryApiResponse = z.infer<typeof masternodeSummaryApiResponseSchema>;
export type MasternodeDistributionApiResponse = z.infer<typeof masternodeDistributionApiResponseSchema>;
export type MasternodeNodesApiResponse = z.infer<typeof masternodeNodesApiResponseSchema>;
