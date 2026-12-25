import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  activeMasternodeVersionsApiResponseSchema,
  banWaveAnalysisApiResponseSchema,
  banAttributionApiResponseSchema,
  marketHistoryApiResponseSchema,
  marketSnapshotApiResponseSchema,
  poseBanArchiveApiResponseSchema,
  poseObservedEventsApiResponseSchema,
  masternodeApiResponseSchema,
  masternodeDistributionApiResponseSchema,
  masternodeEventsApiResponseSchema,
  masternodePaymentQueueApiResponseSchema,
  masternodeHealthApiResponseSchema,
  masternodeNodesApiResponseSchema,
  masternodePayoutsApiResponseSchema,
  masternodeSummaryApiResponseSchema,
  nodeInventoryApiResponseSchema,
  masternodeHistoryApiResponseSchema,
  searchApiResponseSchema,
  statsApiResponseSchema,
  dailyTrendsApiResponseSchema,
} from '@defcon/shared/dist/contracts';

type OpenApiSchema = Record<string, unknown>;
type OpenApiSchemaConverter = (
  schema: unknown,
  options: { target: 'openApi3'; $refStrategy: 'none' }
) => OpenApiSchema;

// The converter's recursive generic return type exceeds TypeScript's depth
// limit for the nested PoSe schemas. Keep that third-party type boundary
// local; the Zod schemas remain the runtime source of truth.
const convertToOpenApiSchema = zodToJsonSchema as unknown as OpenApiSchemaConverter;

export type OpenApiContractName =
  | 'ActiveMasternodeVersionsApiResponse'
  | 'StatsApiResponse'
  | 'DailyTrendsApiResponse'
  | 'SearchApiResponse'
  | 'MarketSnapshotApiResponse'
  | 'MarketHistoryApiResponse'
  | 'MasternodeApiResponse'
  | 'MasternodeSummaryApiResponse'
  | 'MasternodeDistributionApiResponse'
  | 'MasternodeNodesApiResponse'
  | 'MasternodePayoutsApiResponse'
  | 'NodeInventoryApiResponse'
  | 'MasternodeHistoryApiResponse'
  | 'MasternodeEventsApiResponse'
  | 'MasternodePaymentQueueApiResponse'
  | 'MasternodeHealthApiResponse'
  | 'BanWaveAnalysisApiResponse'
  | 'BanAttributionApiResponse'
  | 'PoseBanArchiveApiResponse'
  | 'PoseObservedEventsApiResponse';

function toOpenApiSchema(schema: unknown): OpenApiSchema {
  return convertToOpenApiSchema(schema, {
    target: 'openApi3',
    $refStrategy: 'none',
  }) as OpenApiSchema;
}

/**
 * Runtime response contracts are the single source for these OpenAPI schemas.
 * Do not hand-edit copies of their fields in the OpenAPI document.
 */
export const openApiContractSchemas: Record<OpenApiContractName, OpenApiSchema> = {
  ActiveMasternodeVersionsApiResponse: toOpenApiSchema(activeMasternodeVersionsApiResponseSchema),
  StatsApiResponse: toOpenApiSchema(statsApiResponseSchema),
  DailyTrendsApiResponse: toOpenApiSchema(dailyTrendsApiResponseSchema),
  SearchApiResponse: toOpenApiSchema(searchApiResponseSchema),
  MarketSnapshotApiResponse: toOpenApiSchema(marketSnapshotApiResponseSchema),
  MarketHistoryApiResponse: toOpenApiSchema(marketHistoryApiResponseSchema),
  MasternodeApiResponse: toOpenApiSchema(masternodeApiResponseSchema),
  MasternodeSummaryApiResponse: toOpenApiSchema(masternodeSummaryApiResponseSchema),
  MasternodeDistributionApiResponse: toOpenApiSchema(masternodeDistributionApiResponseSchema),
  MasternodeNodesApiResponse: toOpenApiSchema(masternodeNodesApiResponseSchema),
  MasternodePayoutsApiResponse: toOpenApiSchema(masternodePayoutsApiResponseSchema),
  NodeInventoryApiResponse: toOpenApiSchema(nodeInventoryApiResponseSchema),
  MasternodeHistoryApiResponse: toOpenApiSchema(masternodeHistoryApiResponseSchema),
  MasternodeEventsApiResponse: toOpenApiSchema(masternodeEventsApiResponseSchema),
  MasternodePaymentQueueApiResponse: toOpenApiSchema(masternodePaymentQueueApiResponseSchema),
  MasternodeHealthApiResponse: toOpenApiSchema(masternodeHealthApiResponseSchema),
  BanWaveAnalysisApiResponse: toOpenApiSchema(banWaveAnalysisApiResponseSchema),
  BanAttributionApiResponse: toOpenApiSchema(banAttributionApiResponseSchema),
  PoseBanArchiveApiResponse: toOpenApiSchema(poseBanArchiveApiResponseSchema),
  PoseObservedEventsApiResponse: toOpenApiSchema(poseObservedEventsApiResponseSchema),
};

export function openApiContractRef(name: OpenApiContractName) {
  return `#/components/schemas/${name}`;
}

export function openApiSuccessResponse(name: OpenApiContractName) {
  return {
    description: 'Successful response',
    content: {
      'application/json': {
        schema: { $ref: openApiContractRef(name) },
      },
    },
  };
}
