import express from 'express';
import request from 'supertest';
import docsRoutes from '../src/routes/docs.routes';

describe('docs routes', () => {
  const app = express();
  app.use('/api/docs', docsRoutes);

  it('GET /api/docs/openapi.json returns OpenAPI metadata', async () => {
    const res = await request(app).get('/api/docs/openapi.json');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      openapi: '3.0.3',
      info: {
        title: 'DeFCoN Explorer API',
      },
    });
    expect(Object.keys(res.body.paths || {})).toContain('/api/health');
    expect(Object.keys(res.body.paths || {})).toContain('/api/docs/openapi.json');
  });

  it('binds high-value endpoint documentation to shared runtime response contracts', async () => {
    const res = await request(app).get('/api/docs/openapi.json');
    const contractPaths = [
      ['/api/stats', 'StatsApiResponse'],
      ['/api/search', 'SearchApiResponse'],
      ['/api/market', 'MarketSnapshotApiResponse'],
      ['/api/market/history', 'MarketHistoryApiResponse'],
      ['/api/masternodes', 'MasternodeApiResponse'],
      ['/api/masternodes/summary', 'MasternodeSummaryApiResponse'],
      ['/api/masternodes/distribution', 'MasternodeDistributionApiResponse'],
      ['/api/masternodes/nodes', 'MasternodeNodesApiResponse'],
      ['/api/v1/masternodes/{id}/payouts', 'MasternodePayoutsApiResponse'],
      ['/api/v1/node-inventory', 'NodeInventoryApiResponse'],
      ['/api/v1/masternodes/{id}/history', 'MasternodeHistoryApiResponse'],
      ['/api/v1/masternodes/events', 'MasternodeEventsApiResponse'],
      ['/api/v1/masternodes/payment-queue', 'MasternodePaymentQueueApiResponse'],
      ['/api/v1/masternodes/health', 'MasternodeHealthApiResponse'],
      ['/api/v1/masternodes/ban-waves', 'BanWaveAnalysisApiResponse'],
      ['/api/v1/masternodes/ban-attribution', 'BanAttributionApiResponse'],
      ['/api/v1/masternodes/ban-archive', 'PoseBanArchiveApiResponse'],
      ['/api/v1/network-noise/pose-events', 'PoseObservedEventsApiResponse'],
    ] as const;

    for (const [path, schemaName] of contractPaths) {
      expect(res.body.paths[path].get.responses[200].content['application/json'].schema).toEqual({
        $ref: `#/components/schemas/${schemaName}`,
      });
      expect(res.body.components.schemas[schemaName]).toMatchObject({
        type: 'object',
        required: expect.arrayContaining(['success', 'data']),
      });
    }

    expect(res.body.components.schemas.StatsApiResponse.properties.data.properties.blockHeight).toMatchObject({
      type: 'integer',
      minimum: 0,
    });
    // The two 24-hour amounts are easy to mix up, so the document says what each one counts. The newer
    // fields are optional: an answer without them still fits.
    const stats = res.body.components.schemas.StatsApiResponse.properties.data;
    expect(stats.properties.totalValueTransferred24h.description).toMatch(/^Every output .*block rewards and the staked coins/);
    expect(stats.properties.transferValue24h.description).toMatch(/change included; block rewards and stakes are left out/);
    expect(stats.required).toContain('totalValueTransferred24h');
    expect(stats.required).not.toContain('transferValue24h');
    expect(stats.required).not.toContain('blockCount24h');
    expect(res.body.components.schemas.SearchApiResponse.properties.data.anyOf).toHaveLength(3);
    expect(res.body.components.schemas.MarketHistoryApiResponse.properties.data.properties.status.enum).toEqual([
      'ok',
      'empty',
      'unavailable',
    ]);
    expect(res.body.components.schemas.MarketHistoryApiResponse.properties.data.required).toEqual(
      expect.arrayContaining(['available', 'status', 'source', 'days', 'truncated', 'points'])
    );
    // The current price names its exchange, market and last trade, beside the fields it always had.
    expect(res.body.components.schemas.MarketSnapshotApiResponse.properties.data.required).toEqual(
      expect.arrayContaining([
        'available', 'source', 'lastUpdatedAt', 'freshness', 'ageSeconds', 'price',
        'exchange', 'pair', 'lastTradeAt', 'fetchedAt',
      ])
    );
    expect(res.body.components.schemas.NodeInventoryApiResponse.properties.data.properties.nodes.type).toBe('array');
    expect(res.body.components.schemas.BanWaveAnalysisApiResponse.properties.data.properties.timeline.type).toBe('array');
  });
});
