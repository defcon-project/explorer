import express from 'express';
import request from 'supertest';
import axios from 'axios';
import { marketHistoryApiResponseSchema, marketSnapshotApiResponseSchema } from '@defcon/shared/dist/contracts';
import marketRoutes from '../src/routes/market.routes';
import { config } from '../src/config';
import { logger } from '../src/utils/logger';

const DAY = 86_400;

// What the exchange sent for a query it could not run (seen 2026-12-09 on its
// old trade list): HTTP 200, text/html, the PHP error page instead of JSON.
const EXCHANGE_HTML_ERROR_PAGE =
  '<br />\n<b>Fatal error</b>:  Uncaught mysqli_sql_exception: You have an error in your SQL syntax; ' +
  "check the manual that corresponds to your MySQL server version for the right syntax to use near 'AND unix &gt;= 1796233504' " +
  'at line 10 in /www/wwwroot/exchange/api/v1/market_trades/index.php:33\nStack trace:\n#0 {main}\n  thrown on line <b>33</b><br />\n';

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function trade(id: number, ageSec: number, price: string, quoteAmount: string) {
  return {
    id,
    side: 'buy',
    price,
    base_amount: '1000',
    quote_amount: quoteAmount,
    volume_usd: '0.01',
    timestamp: nowSec() - ageSec,
  };
}

function exchangeAnswer(payload: unknown[]) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    data: { result: 'success', payload },
  };
}

describe('market routes', () => {
  const app = express();
  app.use('/api/market', marketRoutes);

  const originalMarketConfig = { ...config.market };

  // Every history test talks to its own made-up exchange address, so nothing
  // one test read or failed on is remembered for the next.
  function useQutradeHistory(name: string): string {
    const baseUrl = `https://${name}.example/api/v2`;
    Object.assign(config.market, {
      source: 'qutrade',
      qutradeApiV2BaseUrl: baseUrl,
      qutradeHistoryPair: 'dfcn_usdt',
    });
    return baseUrl;
  }

  afterEach(() => {
    jest.restoreAllMocks();
    Object.assign(config.market, originalMarketConfig);
  });

  it('GET /api/market/history returns 400 for invalid days', async () => {
    const res = await request(app).get('/api/market/history').query({ days: 0 });

    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'BAD_REQUEST' },
    });
  });

  it('GET /api/market returns normalized qutrade snapshot', async () => {
    const updatedAt = Math.floor(Date.now() / 1000);
    config.market.source = 'qutrade';
    config.market.qutradeApiBaseUrl = 'https://qutrade.io/api/v1';
    config.market.qutradePairUsdt = 'dfcn_usdt';
    config.market.qutradePairBtc = 'dfcn_btc';

    jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        dfcn_usdt: {
          pair: 'dfcn_usdt',
          last_price: '0.00001011',
          vol_din: '10.9',
          open: '0.00001000',
          updated: updatedAt,
        },
        dfcn_btc: {
          pair: 'dfcn_btc',
          last_price: '0.00000011',
          updated: updatedAt,
        },
      },
    });

    const res = await request(app).get('/api/market');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data).toMatchObject({
      available: true,
      source: 'qutrade',
      price: {
        usd: 0.00001011,
        btc: 0.00000011,
        volume24h: 10.9,
        marketCap: null,
      },
    });
    expect(res.body.data.price.change24h).toBeCloseTo(1.1, 2);
    expect(typeof res.body.data.lastUpdatedAt).toBe('string');
    expect(res.body.data).toMatchObject({ freshness: 'fresh' });
    expect(res.body.data.ageSeconds).toBeLessThanOrEqual(1);
  });

  it('GET /api/market marks an old upstream price as stale', async () => {
    const updatedAt = Math.floor((Date.now() - 11 * 60 * 1000) / 1000);
    config.market.source = 'qutrade';
    config.market.qutradeApiBaseUrl = 'https://market-stale.example/api/v1';
    config.market.qutradePairUsdt = 'dfcn_usdt';
    config.market.qutradePairBtc = 'dfcn_btc';

    jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        dfcn_usdt: { pair: 'dfcn_usdt', price: '0.00001011', trend: '1.1', timestamp: updatedAt },
        dfcn_btc: { pair: 'dfcn_btc', price: '0.00000011', timestamp: updatedAt },
      },
    });

    const res = await request(app).get('/api/market');

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      available: true,
      freshness: 'stale',
    });
    expect(res.body.data.ageSeconds).toBeGreaterThanOrEqual(11 * 60);
  });

  it('GET /api/market/history asks the exchange for the requested period and returns its trades, oldest first', async () => {
    const baseUrl = useQutradeHistory('history-period');
    const newer = trade(4_832_301, 2 * DAY, '0.000003845', '7.027394995');
    const older = trade(4_826_388, 5 * DAY, '0.00000404', '0.51');
    const get = jest.spyOn(axios, 'get').mockResolvedValue(exchangeAnswer([newer, older]));
    const askedAt = nowSec();

    const res = await request(app).get('/api/market/history').query({ days: 7 });

    expect(get).toHaveBeenCalledTimes(1);
    const [url, options] = get.mock.calls[0] as [string, { params: Record<string, unknown> }];
    expect(url).toBe(`${baseUrl}/trading_history`);
    expect(options.params).toMatchObject({ pair: 'DFCN_USDT', limit: 1000 });
    // The exchange's old trade list answered a time filter with an error page;
    // the documented v2 filter is the one that works.
    expect(options.params).not.toHaveProperty('from');
    expect(options.params).not.toHaveProperty('to');
    const minTimestamp = Number(options.params.min_timestamp);
    expect(minTimestamp).toBeGreaterThanOrEqual(askedAt - 7 * DAY);
    expect(minTimestamp).toBeLessThanOrEqual(nowSec() - 7 * DAY);

    expect(res.status).toBe(200);
    expect(marketHistoryApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body).toEqual({
      success: true,
      data: {
        available: true,
        status: 'ok',
        source: 'qutrade',
        days: 7,
        truncated: false,
        points: [
          { timestamp: older.timestamp, priceUsd: 0.00000404, volumeUsd: 0.51 },
          { timestamp: newer.timestamp, priceUsd: 0.000003845, volumeUsd: 7.027394995 },
        ],
      },
    });
  });

  it('GET /api/market/history answers a shorter period from the trades already read, with only that period in it', async () => {
    useQutradeHistory('history-shorter');
    const recent = trade(300, 1 * DAY, '0.0000039', '3');
    const middle = trade(200, 10 * DAY, '0.0000040', '2');
    const old = trade(100, 20 * DAY, '0.0000041', '1');
    const get = jest.spyOn(axios, 'get').mockResolvedValue(exchangeAnswer([recent, middle, old]));

    const month = await request(app).get('/api/market/history').query({ days: 30 });
    const week = await request(app).get('/api/market/history').query({ days: 7 });

    expect(month.body.data.points.map((point: { timestamp: number }) => point.timestamp)).toEqual([
      old.timestamp,
      middle.timestamp,
      recent.timestamp,
    ]);
    expect(week.body.data).toMatchObject({ available: true, status: 'ok', days: 7, truncated: false });
    expect(week.body.data.points).toEqual([
      { timestamp: recent.timestamp, priceUsd: 0.0000039, volumeUsd: 3 },
    ]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('GET /api/market/history reports a period without trades as empty, not as unavailable', async () => {
    useQutradeHistory('history-empty');
    jest.spyOn(axios, 'get').mockResolvedValue(exchangeAnswer([]));
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const res = await request(app).get('/api/market/history').query({ days: 7 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      data: { available: false, status: 'empty', source: 'qutrade', days: 7, truncated: false, points: [] },
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("GET /api/market/history treats the exchange's HTML error page as a failure and logs it", async () => {
    useQutradeHistory('history-html-error');
    jest.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'text/html; charset=UTF-8' },
      data: EXCHANGE_HTML_ERROR_PAGE,
    });
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const res = await request(app).get('/api/market/history').query({ days: 7 });

    expect(res.status).toBe(200);
    expect(marketHistoryApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body).toEqual({
      success: true,
      data: { available: false, status: 'unavailable', source: 'qutrade', days: 7, truncated: false, points: [] },
    });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('trade history'),
      expect.objectContaining({
        reason: 'not_json',
        httpStatus: 200,
        contentType: 'text/html; charset=UTF-8',
        bodyStart: expect.stringContaining('Fatal error'),
      })
    );
  });

  it('GET /api/market/history reports an error answer and a failed connection as unavailable', async () => {
    useQutradeHistory('history-error-answer');
    const get = jest.spyOn(axios, 'get').mockResolvedValue({
      status: 503,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      data: { result: 'error', code: 503, message: 'Service Unavailable' },
    });
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const refused = await request(app).get('/api/market/history').query({ days: 7 });

    expect(refused.body.data).toMatchObject({ available: false, status: 'unavailable', points: [] });
    expect(warn).toHaveBeenLastCalledWith(
      expect.stringContaining('trade history'),
      expect.objectContaining({ reason: 'error_answer', httpStatus: 503, answerMessage: 'Service Unavailable' })
    );

    useQutradeHistory('history-connection');
    get.mockRejectedValue(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }));

    const disconnected = await request(app).get('/api/market/history').query({ days: 7 });

    expect(disconnected.body.data).toMatchObject({ available: false, status: 'unavailable', points: [] });
    expect(warn).toHaveBeenLastCalledWith(
      expect.stringContaining('trade history'),
      expect.objectContaining({ reason: 'request_failed' })
    );
  });

  it('GET /api/market/history does not ask a failing exchange again for every request', async () => {
    useQutradeHistory('history-cooldown');
    const get = jest.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      headers: { 'content-type': 'text/html; charset=UTF-8' },
      data: EXCHANGE_HTML_ERROR_PAGE,
    });
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);

    const first = await request(app).get('/api/market/history').query({ days: 7 });
    const second = await request(app).get('/api/market/history').query({ days: 8 });

    expect(first.body.data.status).toBe('unavailable');
    expect(second.body.data).toMatchObject({ available: false, status: 'unavailable', days: 8 });
    expect(get).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('GET /api/market/history gives CoinGecko answers the same status', async () => {
    config.market.source = 'coingecko';
    config.market.coingeckoId = 'history-coingecko-ok';
    const get = jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        prices: [[1_710_000_000_000, 0.00001]],
        total_volumes: [[1_710_000_000_000, 12.5]],
      },
    });

    const ok = await request(app).get('/api/market/history').query({ days: 7 });

    expect(ok.body.data).toEqual({
      available: true,
      status: 'ok',
      source: 'coingecko',
      days: 7,
      truncated: false,
      points: [{ timestamp: 1_710_000_000, priceUsd: 0.00001, volumeUsd: 12.5 }],
    });

    config.market.coingeckoId = 'history-coingecko-empty';
    get.mockResolvedValue({ data: { prices: [], total_volumes: [] } });

    const empty = await request(app).get('/api/market/history').query({ days: 7 });

    expect(empty.body.data).toMatchObject({ available: false, status: 'empty', points: [] });

    config.market.coingeckoId = 'history-coingecko-broken';
    get.mockResolvedValue({ data: '<html>rate limited</html>' });

    const broken = await request(app).get('/api/market/history').query({ days: 7 });

    expect(broken.body.data).toMatchObject({ available: false, status: 'unavailable', points: [] });
  });

  it('GET /api/market/history with a market that is not USDT stays unavailable and says why once per market', async () => {
    useQutradeHistory('history-btc-market');
    // The server remembers which market it warned about, so each run of this test uses new names.
    const run = `${Date.now()}`;
    const btcMarket = `dfcn_btc${run}`;
    const eurMarket = `dfcn_eur${run}`;
    config.market.qutradeHistoryPair = btcMarket;
    const get = jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      throw new Error(`unexpected request to ${url}`);
    });
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
    const warnings = () => warn.mock.calls.map(([message]) => String(message)).filter((message) => message.includes('QUTRADE_HISTORY_PAIR'));

    const week = await request(app).get('/api/market/history?days=7');
    const month = await request(app).get('/api/market/history?days=30');

    for (const res of [week, month]) {
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({ available: false, status: 'unavailable', source: 'qutrade', points: [] });
    }
    expect(get).not.toHaveBeenCalled();
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toContain(btcMarket);

    // Another wrong market is said once too.
    config.market.qutradeHistoryPair = eurMarket;
    expect((await request(app).get('/api/market/history?days=7')).body.data.available).toBe(false);
    expect(warnings()).toHaveLength(2);
    expect(warnings()[1]).toContain(eurMarket);
  });

  it('GET /api/market/history is unavailable when no price source is configured', async () => {
    config.market.source = 'coingecko';
    config.market.coingeckoId = '';

    const res = await request(app).get('/api/market/history').query({ days: 7 });

    expect(res.status).toBe(200);
    expect(marketHistoryApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body).toEqual({
      success: true,
      data: { available: false, status: 'unavailable', source: null, days: null, truncated: false, points: [] },
    });
  });

  it('GET /api/market returns unavailable when coingecko is not configured', async () => {
    config.market.source = 'coingecko';
    config.market.coingeckoId = '';

    const res = await request(app).get('/api/market');

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      success: true,
      data: {
        available: false,
        source: null,
        price: null,
        exchange: null,
        pair: null,
        lastTradeAt: null,
        fetchedAt: null,
      },
    });
    expect(marketSnapshotApiResponseSchema.safeParse(res.body).success).toBe(true);
  });

  // A made-up exchange per test (its v1 ticker and its v2 trade list), so no test sees the
  // snapshot or the trades another test read.
  function useQutradeSnapshot(name: string) {
    const v1 = `https://${name}.example/api/v1`;
    const v2 = `https://${name}.example/api/v2`;
    Object.assign(config.market, {
      source: 'qutrade',
      qutradeApiBaseUrl: v1,
      qutradeApiV2BaseUrl: v2,
      qutradePairUsdt: 'dfcn_usdt',
      qutradePairBtc: 'dfcn_btc',
    });
    return { tickerUrl: `${v1}/market_data/`, tradesUrl: `${v2}/trading_history` };
  }

  function tickerAnswer(updatedAtSec: number) {
    return {
      data: {
        dfcn_usdt: { pair: 'dfcn_usdt', price: '0.00001011', trend: '1.1', timestamp: updatedAtSec },
        dfcn_btc: { pair: 'dfcn_btc', price: '0.00000011', timestamp: updatedAtSec },
      },
    };
  }

  it('GET /api/market names the exchange and the market of the price, and when that market last traded', async () => {
    const { tickerUrl, tradesUrl } = useQutradeSnapshot('snapshot-last-trade');
    // The ticker moved a minute ago; nobody has traded for 26 hours.
    const tickerAt = nowSec() - 60;
    const last = trade(500, 26 * 3600, '0.00001011', '1.5');
    const earlier = trade(499, 3 * DAY, '0.00001', '2');
    const get = jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url === tickerUrl) return tickerAnswer(tickerAt);
      if (url === tradesUrl) return exchangeAnswer([last, earlier]);
      throw new Error(`unexpected request to ${url}`);
    });
    const askedAt = Date.now();

    const res = await request(app).get('/api/market');

    expect(res.status).toBe(200);
    expect(marketSnapshotApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.data).toMatchObject({
      available: true,
      source: 'qutrade',
      exchange: 'Qutrade',
      pair: 'DFCN/USDT',
      lastTradeAt: new Date(last.timestamp * 1000).toISOString(),
      // The fields from before keep their meaning: the ticker's time, which moves without a trade.
      lastUpdatedAt: new Date(tickerAt * 1000).toISOString(),
      freshness: 'fresh',
      price: { usd: 0.00001011, btc: 0.00000011 },
    });
    const fetchedAt = Date.parse(res.body.data.fetchedAt);
    expect(fetchedAt).toBeGreaterThanOrEqual(askedAt);
    expect(fetchedAt).toBeLessThanOrEqual(Date.now());
    // The trade list is read for the last 30 days, with the market spelled as the exchange wants it.
    const tradesCall = get.mock.calls.find(([url]) => url === tradesUrl) as [string, { params: Record<string, unknown> }];
    expect(tradesCall[1].params).toMatchObject({ pair: 'DFCN_USDT' });
    const minTimestamp = Number(tradesCall[1].params.min_timestamp);
    expect(minTimestamp).toBeGreaterThanOrEqual(Math.floor(askedAt / 1000) - 30 * DAY);
    expect(minTimestamp).toBeLessThanOrEqual(nowSec() - 30 * DAY);
  });

  it('GET /api/market keeps the price when the trade list fails or holds no trade of the last 30 days', async () => {
    const failing = useQutradeSnapshot('snapshot-trades-failing');
    jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url === failing.tickerUrl) return tickerAnswer(nowSec());
      return { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' }, data: EXCHANGE_HTML_ERROR_PAGE };
    });

    const failed = await request(app).get('/api/market');

    expect(failed.status).toBe(200);
    expect(failed.body.data).toMatchObject({ available: true, exchange: 'Qutrade', pair: 'DFCN/USDT', lastTradeAt: null });
    expect(failed.body.data.price.usd).toBe(0.00001011);

    jest.restoreAllMocks();
    const quiet = useQutradeSnapshot('snapshot-trades-quiet');
    jest.spyOn(axios, 'get').mockImplementation(async (url: string) =>
      url === quiet.tickerUrl ? tickerAnswer(nowSec()) : exchangeAnswer([])
    );

    const none = await request(app).get('/api/market');

    expect(none.body.data).toMatchObject({ available: true, pair: 'DFCN/USDT', lastTradeAt: null });
    expect(marketSnapshotApiResponseSchema.safeParse(none.body).success).toBe(true);
  });

  it('GET /api/market does not wait more than five seconds for the trade list', async () => {
    const { tickerUrl } = useQutradeSnapshot('snapshot-trades-slow');
    jest.spyOn(axios, 'get').mockImplementation((url: string) =>
      url === tickerUrl ? Promise.resolve(tickerAnswer(nowSec())) : new Promise(() => {})
    );
    const startedAt = Date.now();

    const res = await request(app).get('/api/market');

    const tookMs = Date.now() - startedAt;
    expect(res.body.data).toMatchObject({ available: true, pair: 'DFCN/USDT', lastTradeAt: null });
    expect(tookMs).toBeGreaterThanOrEqual(4_500);
    expect(tookMs).toBeLessThan(8_000);
  }, 15_000);

  it('GET /api/market with only a BTC price names the exchange, but no market and no last trade', async () => {
    const { tickerUrl, tradesUrl } = useQutradeSnapshot('snapshot-btc-only');
    jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url === tickerUrl) return { data: { dfcn_btc: { pair: 'dfcn_btc', price: '0.00000011', timestamp: nowSec() } } };
      if (url === tradesUrl) return exchangeAnswer([trade(700, 3600, '0.00001011', '1.5')]);
      throw new Error(`unexpected request to ${url}`);
    });

    const res = await request(app).get('/api/market');

    // The market and the last trade describe the USDT market the USD price comes from.
    expect(res.status).toBe(200);
    expect(marketSnapshotApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.data).toMatchObject({
      available: true,
      exchange: 'Qutrade',
      pair: null,
      lastTradeAt: null,
      price: { usd: null, btc: 0.00000011 },
    });
  });

  // The snapshot is kept for CACHE_TTL_SECONDS (at least 5; 10 in CI, a local .env may say more), the
  // trades for a minute. The steps follow the snapshot's lifetime, so the test holds for any value
  // that leaves room for a rebuild within the minute.
  const snapshotTtlMs = Math.max(5, config.cache.ttlSeconds) * 1000;

  it.skipIf(snapshotTtlMs >= 59_000)('GET /api/market asks the exchange for newer trades only once the trades it keeps are a minute old', async () => {
    const { tickerUrl, tradesUrl } = useQutradeSnapshot('snapshot-trades-age');
    jest.useFakeTimers({ toFake: ['Date'] });
    try {
      const startMs = Date.now();
      const last = trade(800, 3600, '0.00001011', '1.5');
      const get = jest.spyOn(axios, 'get').mockImplementation(async (url: string, options?: unknown) => {
        if (url === tickerUrl) return tickerAnswer(nowSec());
        if (url === tradesUrl) {
          // Nothing has been traded since: a request for newer trades gets an empty page.
          const minId = Number((options as { params?: Record<string, unknown> } | undefined)?.params?.min_id ?? 0);
          return exchangeAnswer(minId > last.id ? [] : [last]);
        }
        throw new Error(`unexpected request to ${url}`);
      });
      const calls = (url: string) => get.mock.calls.filter(([called]) => called === url);
      const lastTradeAt = new Date(last.timestamp * 1000).toISOString();

      expect((await request(app).get('/api/market')).body.data.lastTradeAt).toBe(lastTradeAt);
      expect(calls(tradesUrl)).toHaveLength(1);

      // A second short of a minute the snapshot is rebuilt, from the trades already read.
      const justUnderAMinute = startMs + 59_000;
      jest.setSystemTime(justUnderAMinute);
      expect((await request(app).get('/api/market')).body.data.lastTradeAt).toBe(lastTradeAt);
      expect(calls(tickerUrl)).toHaveLength(2);
      expect(calls(tradesUrl)).toHaveLength(1);

      // At the next rebuild, past the minute, the exchange is asked, and only for trades newer than the one kept.
      jest.setSystemTime(justUnderAMinute + snapshotTtlMs + 1_000);
      expect((await request(app).get('/api/market')).body.data.lastTradeAt).toBe(lastTradeAt);
      expect(calls(tickerUrl)).toHaveLength(3);
      const refresh = calls(tradesUrl);
      expect(refresh).toHaveLength(2);
      expect((refresh[1] as [string, { params: Record<string, unknown> }])[1].params).toMatchObject({
        pair: 'DFCN_USDT',
        min_id: 801,
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('GET /api/market gives an averaged CoinGecko price as DFCN/USD, without an exchange or a last trade', async () => {
    Object.assign(config.market, { source: 'coingecko', coingeckoId: 'snapshot-coingecko-test' });
    const updatedAt = nowSec() - 30;
    jest.spyOn(axios, 'get').mockResolvedValue({
      data: { 'snapshot-coingecko-test': { usd: 0.0000101, btc: 0.00000011, usd_24h_change: 2, last_updated_at: updatedAt } },
    });

    const res = await request(app).get('/api/market');

    expect(marketSnapshotApiResponseSchema.safeParse(res.body).success).toBe(true);
    expect(res.body.data).toMatchObject({
      available: true,
      source: 'coingecko',
      exchange: null,
      pair: 'DFCN/USD',
      lastTradeAt: null,
      lastUpdatedAt: new Date(updatedAt * 1000).toISOString(),
    });
    expect(typeof res.body.data.fetchedAt).toBe('string');
  });
});
