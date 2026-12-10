import axios from 'axios';
import {
  loadQutradeTrades,
  QutradeTradesError,
  type QutradeTradesRequest,
  type QutradeTradesResult,
} from '../src/services/qutradeTrades.service';
import { logger } from '../src/utils/logger';

const NOW_MS = Date.UTC(2026, 11, 9, 18, 0, 0);
const NOW_SEC = NOW_MS / 1000;
const DAY = 86_400;
const MAX_AGE_MS = 10_000;
const FIELDS = 'id,price,base_amount,quote_amount,timestamp';

const HTML_ERROR_PAGE =
  '<br />\n<b>Fatal error</b>:  Uncaught mysqli_sql_exception: You have an error in your SQL syntax\n' +
  'Stack trace:\n#0 {main}\n  thrown on line <b>33</b><br />\n';

type ExchangeTrade = {
  id: number;
  timestamp: number;
  price?: unknown;
  base_amount?: unknown;
  quote_amount?: unknown;
};

type ExchangeRequest = { atMs: number; answeredAtMs: number; url: string; params: Record<string, unknown> };

function exchangeTrade(id: number, timestamp: number): ExchangeTrade {
  return { id, timestamp, price: '0.000004', base_amount: '500000', quote_amount: '2' };
}

/** `count` trades with ids from `firstId` up, one a minute, the newest `newestAgeSec` old. */
function tradeRun(count: number, firstId: number, newestAgeSec: number): ExchangeTrade[] {
  return Array.from({ length: count }, (_unused, index) =>
    exchangeTrade(firstId + index, NOW_SEC - newestAgeSec - (count - 1 - index) * 60)
  );
}

function success(payload: unknown[]) {
  return {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8' },
    data: { result: 'success', payload },
  };
}

function htmlErrorPage() {
  return { status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' }, data: HTML_ERROR_PAGE };
}

/**
 * Stands in for the exchange's v2 trade list: applies the documented filters
 * and returns the newest matching trades first, a page at a time.
 */
function fakeExchange(initialTrades: ExchangeTrade[] = []) {
  const exchange = {
    trades: [...initialTrades],
    requests: [] as ExchangeRequest[],
    /** Answers request number `n` (from 1) itself when it returns something. */
    override: null as null | ((n: number, params: Record<string, unknown>) => unknown),
    /** How long the exchange takes to answer. */
    answerDelayMs: 0,
  };

  jest.spyOn(axios, 'get').mockImplementation(async (url: string, options?: unknown) => {
    const params = { ...((options as { params: Record<string, unknown> }).params ?? {}) };
    const entry: ExchangeRequest = { atMs: Date.now(), answeredAtMs: Date.now(), url, params };
    exchange.requests.push(entry);
    if (exchange.answerDelayMs > 0) {
      await new Promise((resolve) => {
        setTimeout(resolve, exchange.answerDelayMs);
      });
      entry.answeredAtMs = Date.now();
    }

    const overridden = exchange.override?.(exchange.requests.length, params);
    if (overridden !== undefined && overridden !== null) {
      if (overridden instanceof Error) throw overridden;
      return overridden;
    }

    const minTimestamp = Number(params.min_timestamp ?? 1);
    const minId = Number(params.min_id ?? 1);
    const maxId = Number(params.max_id ?? Number.MAX_SAFE_INTEGER);
    const page = exchange.trades
      .filter((trade) => trade.timestamp >= minTimestamp && trade.id >= minId && trade.id <= maxId)
      .sort((a, b) => b.id - a.id)
      .slice(0, Number(params.limit));
    return success(page);
  });

  return exchange;
}

let marketNumber = 0;

/** A market nobody has read yet: what one test keeps is not there for the next. */
function newMarket(fromSec: number): QutradeTradesRequest {
  marketNumber += 1;
  return {
    baseUrl: `https://exchange-${marketNumber}.example/api/v2`,
    pair: 'DFCN_USDT',
    fromSec,
    maxAgeMs: MAX_AGE_MS,
  };
}

/** Runs one load to its end, letting the waits between the pages pass. */
async function load(request: QutradeTradesRequest): Promise<QutradeTradesResult> {
  let outcome: { result: QutradeTradesResult } | { error: unknown } | null = null;
  loadQutradeTrades(request).then(
    (result) => {
      outcome = { result };
    },
    (error: unknown) => {
      outcome = { error };
    }
  );
  while (outcome === null) {
    await jest.advanceTimersByTimeAsync(50);
  }
  const settled = outcome as { result: QutradeTradesResult } | { error: unknown };
  if ('error' in settled) throw settled.error;
  return settled.result;
}

async function loadError(request: QutradeTradesRequest): Promise<QutradeTradesError> {
  try {
    await load(request);
  } catch (error) {
    expect(error).toBeInstanceOf(QutradeTradesError);
    return error as QutradeTradesError;
  }
  throw new Error('the load was expected to fail');
}

function ids(result: QutradeTradesResult): number[] {
  return result.trades.map((trade) => trade.id);
}

describe('Qutrade trade history', () => {
  let warn: ReturnType<typeof jest.spyOn>;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(NOW_MS);
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('asks for the period with the documented time filter and returns its trades oldest first', async () => {
    const exchange = fakeExchange([
      exchangeTrade(5, NOW_SEC - 40 * DAY),
      { id: 10, timestamp: NOW_SEC - 2 * DAY, price: '0.00000404', base_amount: '126237', quote_amount: '0.51' },
      { id: 11, timestamp: NOW_SEC - 1 * DAY, price: '0.000003845', base_amount: '1827671', quote_amount: '7.027394995' },
    ]);
    const request = newMarket(NOW_SEC - 7 * DAY);

    const result = await load(request);

    expect(exchange.requests).toHaveLength(1);
    expect(exchange.requests[0].url).toBe(`${request.baseUrl}/trading_history`);
    expect(exchange.requests[0].params).toEqual({
      pair: 'DFCN_USDT',
      field: FIELDS,
      min_timestamp: NOW_SEC - 7 * DAY,
      limit: 1000,
    });
    expect(result).toEqual({
      trades: [
        { id: 10, timestamp: NOW_SEC - 2 * DAY, price: 0.00000404, quoteVolume: 0.51 },
        { id: 11, timestamp: NOW_SEC - 1 * DAY, price: 0.000003845, quoteVolume: 7.027394995 },
      ],
      truncated: false,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('takes the trade size from the quote amount, else from the coins traded, else leaves it unknown', async () => {
    fakeExchange([
      { id: 1, timestamp: NOW_SEC - 300, price: '0.5', base_amount: '10', quote_amount: '4.9' },
      { id: 2, timestamp: NOW_SEC - 200, price: '0.5', base_amount: '10' },
      { id: 3, timestamp: NOW_SEC - 100, price: 0.5 },
    ]);

    const result = await load(newMarket(NOW_SEC - DAY));

    expect(result.trades.map((trade) => trade.quoteVolume)).toEqual([4.9, 5, null]);
  });

  it('reads a long period a page at a time, never faster than the exchange allows', async () => {
    const exchange = fakeExchange(tradeRun(2500, 1, 3600));
    exchange.answerDelayMs = 400;
    const request = newMarket(NOW_SEC - 7 * DAY);

    const result = await load(request);

    expect(exchange.requests.map((entry) => entry.params.max_id)).toEqual([undefined, 1500, 500]);
    for (const entry of exchange.requests) {
      expect(entry.params).toMatchObject({ min_timestamp: NOW_SEC - 7 * DAY, limit: 1000 });
    }
    // Documented limit: one request a second, which the exchange counts from
    // its previous answer.
    expect(exchange.requests[1].atMs - exchange.requests[0].answeredAtMs).toBeGreaterThanOrEqual(1200);
    expect(exchange.requests[2].atMs - exchange.requests[1].answeredAtMs).toBeGreaterThanOrEqual(1200);
    expect(ids(result)).toEqual(Array.from({ length: 2500 }, (_unused, index) => index + 1));
    expect(result.truncated).toBe(false);
  });

  it('answers from the trades it keeps while they are fresh, a shorter period included', async () => {
    const exchange = fakeExchange([
      exchangeTrade(100, NOW_SEC - 20 * DAY),
      exchangeTrade(200, NOW_SEC - 10 * DAY),
      exchangeTrade(300, NOW_SEC - 1 * DAY),
    ]);
    const month = newMarket(NOW_SEC - 30 * DAY);

    expect(ids(await load(month))).toEqual([100, 200, 300]);
    const week = await load({ ...month, fromSec: NOW_SEC - 7 * DAY });
    const monthAgain = await load(month);

    expect(week).toMatchObject({ truncated: false });
    expect(ids(week)).toEqual([300]);
    expect(ids(monthAgain)).toEqual([100, 200, 300]);
    expect(exchange.requests).toHaveLength(1);
  });

  it('once the kept trades are old, asks only for trades newer than the newest one kept', async () => {
    const exchange = fakeExchange([exchangeTrade(10, NOW_SEC - 2 * DAY), exchangeTrade(11, NOW_SEC - DAY)]);
    const request = newMarket(NOW_SEC - 7 * DAY);
    await load(request);

    exchange.trades.push(exchangeTrade(12, NOW_SEC + 5));
    await jest.advanceTimersByTimeAsync(MAX_AGE_MS);
    const refreshed = await load(request);

    expect(exchange.requests).toHaveLength(2);
    expect(exchange.requests[1].params).toEqual({ pair: 'DFCN_USDT', field: FIELDS, min_id: 12, limit: 1000 });
    expect(ids(refreshed)).toEqual([10, 11, 12]);
    expect(refreshed.truncated).toBe(false);
  });

  it('for a longer period reads only the part older than the trades it keeps', async () => {
    const exchange = fakeExchange([
      exchangeTrade(5, NOW_SEC - 40 * DAY),
      exchangeTrade(10, NOW_SEC - 2 * DAY),
      exchangeTrade(11, NOW_SEC - DAY),
    ]);
    const week = newMarket(NOW_SEC - 7 * DAY);
    expect(ids(await load(week))).toEqual([10, 11]);

    const twoMonths = await load({ ...week, fromSec: NOW_SEC - 60 * DAY });
    const month = await load({ ...week, fromSec: NOW_SEC - 30 * DAY });

    expect(exchange.requests).toHaveLength(2);
    expect(exchange.requests[1].params).toEqual({
      pair: 'DFCN_USDT',
      field: FIELDS,
      min_timestamp: NOW_SEC - 60 * DAY,
      max_id: 9,
      limit: 1000,
    });
    expect(ids(twoMonths)).toEqual([5, 10, 11]);
    expect(twoMonths.truncated).toBe(false);
    expect(ids(month)).toEqual([10, 11]);
  });

  it('asks for nothing older once it keeps the very first trade of the exchange', async () => {
    const exchange = fakeExchange([exchangeTrade(1, NOW_SEC - 2 * DAY), exchangeTrade(2, NOW_SEC - DAY)]);
    const week = newMarket(NOW_SEC - 7 * DAY);
    expect(ids(await load(week))).toEqual([1, 2]);

    // No id is below 1, and the exchange rejects an id filter of 0.
    const month = await load({ ...week, fromSec: NOW_SEC - 30 * DAY });

    expect(exchange.requests).toHaveLength(1);
    expect(ids(month)).toEqual([1, 2]);
    expect(month.truncated).toBe(false);
  });

  it('reports a period without trades as an empty list and asks again only when that answer is old', async () => {
    const exchange = fakeExchange([exchangeTrade(1, NOW_SEC - 40 * DAY)]);
    const request = newMarket(NOW_SEC - 7 * DAY);

    expect(await load(request)).toEqual({ trades: [], truncated: false });
    expect(await load(request)).toEqual({ trades: [], truncated: false });
    expect(exchange.requests).toHaveLength(1);

    exchange.trades.push(exchangeTrade(2, NOW_SEC + 1));
    await jest.advanceTimersByTimeAsync(MAX_AGE_MS);

    expect(ids(await load(request))).toEqual([2]);
    expect(exchange.requests).toHaveLength(2);
    expect(exchange.requests[1].params).toEqual({
      pair: 'DFCN_USDT',
      field: FIELDS,
      min_timestamp: NOW_SEC - 7 * DAY,
      limit: 1000,
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("fails on the exchange's HTML error page, logs it once, and asks again only after a pause", async () => {
    const exchange = fakeExchange([exchangeTrade(10, NOW_SEC - DAY)]);
    exchange.override = () => htmlErrorPage();
    const request = newMarket(NOW_SEC - 7 * DAY);

    const first = await loadError(request);
    const second = await loadError({ ...request, fromSec: NOW_SEC - 30 * DAY });

    expect(first.reason).toBe('not_json');
    expect(second.reason).toBe('not_json');
    expect(exchange.requests).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('Qutrade trade history request failed', {
      reason: 'not_json',
      httpStatus: 200,
      contentType: 'text/html; charset=UTF-8',
      bodyStart: expect.stringMatching(/^<br \/> <b>Fatal error<\/b>: Uncaught mysqli_sql_exception/),
    });

    exchange.override = null;
    await jest.advanceTimersByTimeAsync(MAX_AGE_MS);

    expect(ids(await load(request))).toEqual([10]);
    expect(exchange.requests).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    [
      'the rate limit answer',
      {
        status: 429,
        headers: {},
        data: { result: 'error', code: 429, message: 'Too Many Requests', details: 'The limit for this endpoint is 1 request / 1 second.' },
      },
      'error_answer',
      { httpStatus: 429, answerCode: 429, answerMessage: 'Too Many Requests' },
    ],
    [
      'an error answer with status 200',
      { status: 200, headers: {}, data: { result: 'error', code: 400, message: 'Bad Request', details: 'The pair parameter is invalid.' } },
      'error_answer',
      { httpStatus: 200, answerCode: 400, answerDetails: 'The pair parameter is invalid.' },
    ],
    [
      'a success answer with an error status',
      { status: 503, headers: {}, data: { result: 'success', payload: [] } },
      'error_answer',
      { httpStatus: 503 },
    ],
    ['a success answer without a trade list', { status: 200, headers: {}, data: { result: 'success' } }, 'unexpected_answer', { httpStatus: 200 }],
    ['a bare list', { status: 200, headers: {}, data: [] }, 'unexpected_answer', { httpStatus: 200 }],
    ['an empty body', { status: 200, headers: {}, data: '' }, 'not_json', { httpStatus: 200, bodyStart: '' }],
    ['no body', { status: 200, headers: {}, data: null }, 'not_json', { httpStatus: 200, bodyStart: 'null' }],
    [
      'a trade without an id',
      success([{ timestamp: NOW_SEC - 60, price: '0.5', quote_amount: '1' }]),
      'unexpected_answer',
      { problem: 'a trade without a usable id, time or price' },
    ],
    [
      'a trade timed in milliseconds',
      success([{ id: 7, timestamp: NOW_MS, price: '0.5', quote_amount: '1' }]),
      'unexpected_answer',
      { problem: 'a trade without a usable id, time or price' },
    ],
    [
      'a trade with a price that is not a number',
      success([{ id: 7, timestamp: NOW_SEC - 60, price: '0.5 USDT', quote_amount: '1' }]),
      'unexpected_answer',
      { problem: 'a trade without a usable id, time or price' },
    ],
    [
      'a trade with a zero price',
      success([{ id: 7, timestamp: NOW_SEC - 60, price: '0', quote_amount: '1' }]),
      'unexpected_answer',
      { problem: 'a trade without a usable id, time or price' },
    ],
    [
      'a failed connection',
      Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }),
      'request_failed',
      { errorCode: 'ECONNRESET', errorMessage: 'socket hang up' },
    ],
  ])('treats %s as a failure, not as a period without trades', async (_name, answer, reason, detail) => {
    const exchange = fakeExchange([exchangeTrade(10, NOW_SEC - DAY)]);
    exchange.override = () => answer;

    const error = await loadError(newMarket(NOW_SEC - 7 * DAY));

    expect(error.reason).toBe(reason);
    expect(error.detail).toMatchObject(detail);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      'Qutrade trade history request failed',
      expect.objectContaining({ reason, ...detail })
    );
  });

  it('asks once more, after a longer pause, when the exchange refuses a request as too early', async () => {
    const exchange = fakeExchange([exchangeTrade(10, NOW_SEC - DAY)]);
    const refusal = {
      status: 429,
      headers: {},
      data: { result: 'error', code: 429, message: 'Too Many Requests' },
    };
    exchange.override = (n) => (n === 1 ? refusal : null);

    const result = await load(newMarket(NOW_SEC - 7 * DAY));

    expect(exchange.requests).toHaveLength(2);
    expect(exchange.requests[1].atMs - exchange.requests[0].answeredAtMs).toBeGreaterThanOrEqual(2500);
    expect(exchange.requests[1].params).toEqual(exchange.requests[0].params);
    expect(ids(result)).toEqual([10]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('gives up on a request the exchange refuses twice', async () => {
    const exchange = fakeExchange([exchangeTrade(10, NOW_SEC - DAY)]);
    exchange.override = () => ({
      status: 429,
      headers: {},
      data: { result: 'error', code: 429, message: 'Too Many Requests' },
    });

    const error = await loadError(newMarket(NOW_SEC - 7 * DAY));

    expect(exchange.requests).toHaveLength(2);
    expect(error.reason).toBe('error_answer');
    expect(error.detail).toMatchObject({ httpStatus: 429 });
  });

  it('fails when the exchange answers an older page with trades it was not asked for', async () => {
    const trades = tradeRun(1500, 1, 3600);
    const exchange = fakeExchange(trades);
    const newestPage = success([...trades].sort((a, b) => b.id - a.id).slice(0, 1000));
    // The second request asks for ids up to 500; the newest page comes again.
    exchange.override = (n) => (n === 2 ? newestPage : null);

    const error = await loadError(newMarket(NOW_SEC - 7 * DAY));

    expect(exchange.requests[1].params.max_id).toBe(500);
    expect(error.reason).toBe('unexpected_answer');
    expect(error.detail).toMatchObject({ problem: 'trades outside the id range that was asked for' });
  });

  it('keeps the pages read before a failure and carries on from them', async () => {
    const exchange = fakeExchange(tradeRun(2500, 1, 3600));
    exchange.override = (n) => (n === 2 ? htmlErrorPage() : null);
    const request = newMarket(NOW_SEC - 7 * DAY);

    expect((await loadError(request)).reason).toBe('not_json');
    expect(exchange.requests).toHaveLength(2);

    await jest.advanceTimersByTimeAsync(MAX_AGE_MS);
    const result = await load(request);

    // Newer than the newest trade kept, then the two older pages: the newest
    // page is not read a second time.
    expect(exchange.requests.slice(2).map((entry) => entry.params)).toEqual([
      { pair: 'DFCN_USDT', field: FIELDS, min_id: 2501, limit: 1000 },
      { pair: 'DFCN_USDT', field: FIELDS, min_timestamp: NOW_SEC - 7 * DAY, max_id: 1500, limit: 1000 },
      { pair: 'DFCN_USDT', field: FIELDS, min_timestamp: NOW_SEC - 7 * DAY, max_id: 500, limit: 1000 },
    ]);
    expect(result.trades).toHaveLength(2500);
    expect(result.truncated).toBe(false);
  });

  it('reads at most 30 pages in one load, says the period is truncated, and carries on in the next load', async () => {
    const exchange = fakeExchange(tradeRun(31_500, 1, 3600));
    const request = newMarket(NOW_SEC - 30 * DAY);

    const first = await load(request);

    expect(exchange.requests).toHaveLength(30);
    expect(first.truncated).toBe(true);
    expect(first.trades).toHaveLength(30_000);
    expect(first.trades[0].id).toBe(1501);
    expect(first.trades[first.trades.length - 1].id).toBe(31_500);

    const second = await load(request);

    expect(exchange.requests.slice(30).map((entry) => [entry.params.min_id, entry.params.max_id])).toEqual([
      [31_501, undefined],
      [undefined, 1500],
      [undefined, 500],
    ]);
    expect(second.truncated).toBe(false);
    expect(second.trades).toHaveLength(31_500);
    expect(second.trades[0].id).toBe(1);
  });

  it('stops a load on a slow exchange after 45 seconds and carries on in the next load', async () => {
    const exchange = fakeExchange(tradeRun(10_000, 1, 3600));
    exchange.answerDelayMs = 10_000;
    const request = newMarket(NOW_SEC - 30 * DAY);

    const first = await load(request);

    // Every answer takes 10 seconds and the next page is asked for 1.2 seconds
    // later; the fifth answer comes at 54.8 seconds, past the limit.
    expect(exchange.requests.map((entry) => entry.atMs - NOW_MS)).toEqual([0, 11_200, 22_400, 33_600, 44_800]);
    expect(first.truncated).toBe(true);
    expect(first.trades).toHaveLength(5000);
    expect(first.trades[0].id).toBe(5001);

    exchange.answerDelayMs = 0;
    const second = await load(request);

    expect(second.truncated).toBe(false);
    expect(second.trades).toHaveLength(10_000);
    expect(second.trades[0].id).toBe(1);
  });

  it('does not count the oldest second of a stopped load as complete: it may go on in the next page', async () => {
    // Trades 499, 500 and 501 share one second; a page of 1000 (newest first) ends at 501.
    const trades = tradeRun(1500, 1, 3600);
    const shared = trades[500].timestamp;
    trades[498].timestamp = shared;
    trades[499].timestamp = shared;
    const exchange = fakeExchange(trades);
    // The first answer comes after the 45 seconds one load may spend, so the load stops after it.
    exchange.answerDelayMs = 50_000;

    const request = newMarket(NOW_SEC - 30 * DAY);
    const first = await load(request);

    expect(exchange.requests).toHaveLength(1);
    expect(first.truncated).toBe(true);
    expect(first.trades[0]).toMatchObject({ id: 501, timestamp: shared });

    // A period that starts in that very second needs the rest of it from the exchange.
    exchange.answerDelayMs = 0;
    const result = await load({ ...request, fromSec: shared });

    expect(exchange.requests.slice(1).map((entry) => entry.params)).toEqual([
      { pair: 'DFCN_USDT', field: FIELDS, min_id: 1501, limit: 1000 },
      { pair: 'DFCN_USDT', field: FIELDS, min_timestamp: shared, max_id: 500, limit: 1000 },
    ]);
    expect(result.truncated).toBe(false);
    expect(result.trades.filter((trade) => trade.timestamp === shared).map((trade) => trade.id)).toEqual([499, 500, 501]);
  });

  it('when more new trades arrived than one load can read, keeps the new ones and loads the older part again', async () => {
    const exchange = fakeExchange([exchangeTrade(1, NOW_SEC - 2 * DAY)]);
    const request = newMarket(NOW_SEC - 7 * DAY);
    expect(ids(await load(request))).toEqual([1]);

    exchange.trades.push(...tradeRun(30_500, 2, -30_500 * 60));
    await jest.advanceTimersByTimeAsync(31_000 * 60 * 1000);
    const wide = { ...request, fromSec: NOW_SEC - 7 * DAY };
    const first = await load(wide);

    expect(exchange.requests).toHaveLength(31);
    expect(first.truncated).toBe(true);
    expect(first.trades).toHaveLength(30_000);
    expect(first.trades[0].id).toBe(502);

    await jest.advanceTimersByTimeAsync(MAX_AGE_MS);
    const second = await load(wide);

    expect(second.truncated).toBe(false);
    expect(second.trades).toHaveLength(30_501);
    expect(second.trades[0].id).toBe(1);
  });

  it('runs the loads of one market one after the other', async () => {
    const exchange = fakeExchange([
      exchangeTrade(5, NOW_SEC - 20 * DAY),
      exchangeTrade(10, NOW_SEC - 2 * DAY),
    ]);
    const week = newMarket(NOW_SEC - 7 * DAY);
    const month = { ...week, fromSec: NOW_SEC - 30 * DAY };

    const results: Record<string, QutradeTradesResult> = {};
    const both = Promise.all([
      loadQutradeTrades(week).then((result) => {
        results.week = result;
      }),
      loadQutradeTrades(month).then((result) => {
        results.month = result;
      }),
    ]);
    await jest.advanceTimersByTimeAsync(5000);
    await both;

    expect(exchange.requests.map((entry) => entry.params.max_id)).toEqual([undefined, 9]);
    expect(exchange.requests[1].atMs - exchange.requests[0].answeredAtMs).toBeGreaterThanOrEqual(1200);
    expect(ids(results.week)).toEqual([10]);
    expect(ids(results.month)).toEqual([5, 10]);
  });

  it('drops trades older than 400 days and does not ask for them', async () => {
    const exchange = fakeExchange([
      exchangeTrade(1, NOW_SEC - 450 * DAY),
      exchangeTrade(2, NOW_SEC - 390 * DAY),
      exchangeTrade(3, NOW_SEC - DAY),
    ]);
    const request = newMarket(NOW_SEC - 500 * DAY);

    const first = await load(request);

    expect(exchange.requests).toHaveLength(1);
    expect(exchange.requests[0].params.min_timestamp).toBe(NOW_SEC - 400 * DAY);
    expect(ids(first)).toEqual([2, 3]);
    // Trades older than the ones kept exist in the period that was asked for.
    expect(first.truncated).toBe(true);

    // Twenty days on, trade 2 is 410 days old.
    await jest.advanceTimersByTimeAsync(20 * DAY * 1000);
    const later = await load({ ...request, fromSec: Math.floor(Date.now() / 1000) - 365 * DAY });
    const tooFarBack = await load({ ...request, fromSec: Math.floor(Date.now() / 1000) - 500 * DAY });

    expect(ids(later)).toEqual([3]);
    expect(later.truncated).toBe(false);
    expect(ids(tooFarBack)).toEqual([3]);
    expect(tooFarBack.truncated).toBe(true);
    // One request for newer trades; nothing older is asked for again.
    expect(exchange.requests).toHaveLength(2);
    expect(exchange.requests[1].params).toEqual({ pair: 'DFCN_USDT', field: FIELDS, min_id: 4, limit: 1000 });
  });
});
