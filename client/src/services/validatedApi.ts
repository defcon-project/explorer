import {
  banAttributionApiResponseSchema,
  burnApiResponseSchema,
  poseObservedEventsApiResponseSchema,
  dailyTrendsApiResponseSchema,
  dnsSeederNodesApiResponseSchema,
  masternodeDetailApiResponseSchema,
  masternodeNodeEventsApiResponseSchema,
  masternodePayoutsApiResponseSchema,
} from '@defcon/shared';
import type { BanAttributionQuery, BanAttributionProof } from '@defcon/shared/dist/contracts';
import { masternodeHistoryApiResponseSchema } from '@defcon/shared';
import { api, isNotFoundError } from './api';

// The requests whose answers are checked against a schema. They live apart from `api.ts`, which
// every page loads: the schemas and the library that reads them (zod) are then downloaded only
// with the pages that use these requests. Import nothing from here in code the first visit loads;
// `e2e/first-load-bundle.spec.ts` guards that. For the same reason `shared/package.json` marks the
// shared package as free of side effects: without it the bundler keeps every schema module that
// the package's index re-exports, wherever the index is imported.

/** What was burned: the sum, one page of the list, and what waits for a block. */
export async function fetchBurnPage(page: number, limit: number) {
  const { data } = await api.get('/burn', { params: { page, limit } });
  return burnApiResponseSchema.parse(data);
}

/** What the chain's transactions did to one masternode. The answer must name the same registration. */
export async function fetchMasternodeHistory(proTxHash: string) {
  const { data } = await api.get(`/v1/masternodes/${encodeURIComponent(proTxHash)}/history`);
  const history = masternodeHistoryApiResponseSchema.parse(data).data;
  if (history.proTxHash !== proTxHash.toLowerCase()) throw new Error('History of another masternode');
  return history;
}

export async function fetchBanAttribution(params: BanAttributionQuery) {
  const { data } = await api.get('/v1/masternodes/ban-attribution', { params });
  const result = banAttributionApiResponseSchema.parse(data).data;
  if (result.proTxHash !== params.proTxHash || result.banHeight !== params.banHeight) throw new Error('Ban identity mismatch');
  return result;
}

export async function fetchBanObservations(proof: BanAttributionProof, page: number) {
  const { data } = await api.get('/v1/network-noise/pose-events', { params: {
    proTxHash: proof.proTxHash, eventBlockHeight: proof.blockHeight, eventBlockHash: proof.blockHash,
    quorumType: proof.quorumType, quorumHash: proof.quorumHash, hours: 8760, limit: 20, page,
  } });
  const result = poseObservedEventsApiResponseSchema.parse(data).data;
  if (result.page !== page || result.limit !== 20) throw new Error('Observation page mismatch');
  if (result.events.some(e => e.proTxHash !== proof.proTxHash || e.eventBlockHeight !== proof.blockHeight
    || e.eventBlockHash !== proof.blockHash || e.quorumType !== proof.quorumType || e.quorumHash !== proof.quorumHash)) {
    throw new Error('Observation anchor mismatch');
  }
  return result;
}

/**
 * One masternode registration by proTxHash, or null when the snapshot does not list it (404).
 * The answer must name the same registration.
 */
export async function fetchMasternodeDetail(proTxHash: string) {
  const wanted = proTxHash.toLowerCase();
  try {
    const { data } = await api.get(`/v1/masternodes/${encodeURIComponent(wanted)}`);
    const parsed = masternodeDetailApiResponseSchema.safeParse(data);
    if (!parsed.success) throw new Error('The masternode answer could not be read');
    const node = parsed.data.data;
    if ((node.proTxHash ?? '').toLowerCase() !== wanted) throw new Error('Masternode identity mismatch');
    return node;
  } catch (error) {
    if (isNotFoundError(error)) return null;
    throw error;
  }
}

/** What the blocks of the last `days` days paid to one masternode. The answer must name the same registration. */
export async function fetchMasternodePayouts(proTxHash: string, days: string) {
  const { data } = await api.get(`/v1/masternodes/${encodeURIComponent(proTxHash)}/payouts`, { params: { days } });
  const payouts = masternodePayoutsApiResponseSchema.parse(data).data;
  if (payouts.proTxHash !== proTxHash.toLowerCase() || String(payouts.days) !== days) throw new Error('Payouts of another masternode or period');
  return payouts;
}

/**
 * The stored events of one node id (its collateral outpoint), newest first. Every event must
 * belong to that node id; which of them belong to one registration is decided by the caller.
 */
export async function fetchMasternodeNodeEvents(nodeId: string, limit = 50) {
  const { data } = await api.get(`/v1/masternodes/${encodeURIComponent(nodeId)}/events`, { params: { limit } });
  const parsed = masternodeNodeEventsApiResponseSchema.safeParse(data);
  if (!parsed.success) throw new Error('The masternode events could not be read');
  const events = parsed.data.data;
  if (events.some((event) => event.nodeId !== nodeId)) throw new Error('Masternode event identity mismatch');
  return events;
}

export async function fetchDnsSeederNodes() {
  // DNS seeder snapshots may change independently of the SPA bundle. Always
  // bypass browser/CDN response caches; the API still coalesces upstream work.
  const { data } = await api.get('/network/dns-seeder-nodes', {
    params: { t: Date.now() },
  });
  return dnsSeederNodesApiResponseSchema.parse(data);
}

/** What the chain did on each finished day of the last 30, 90 or 365. */
export async function fetchDailyTrends(days: string) {
  const { data } = await api.get('/v1/network/daily', { params: { days } });
  return dailyTrendsApiResponseSchema.parse(data).data;
}
