import axios from 'axios';
import { logger } from '../utils/logger';

/**
 * Trades of one Qutrade market, read through the exchange's public v2 API
 * ("Trading history" in https://qutrade.io/en/?api_documentation_v2).
 *
 * The exchange returns at most 1000 trades a page, newest first, and allows one
 * request a second. A long period takes many pages, so the trades are kept in
 * memory and shared by every period asked for: the first load reads as far back
 * as it needs, a load for a longer period reads only the older part, and a
 * refresh asks only for trades newer than the newest one kept.
 */

const PAGE_SIZE = 1000;
const TRADE_FIELDS = 'id,price,base_amount,quote_amount,timestamp';
/**
 * The documented limit is one request a second. The exchange counts it from
 * when it answered, not from when we asked (measured 2026-12-09: a request 1.1
 * seconds after the start of a slow one was refused), so the pause runs from
 * the arrival of the previous answer.
 */
const PAUSE_AFTER_ANSWER_MS = 1200;
/** A refused request (HTTP 429) is tried once more after this longer pause. */
const PAUSE_AFTER_REFUSAL_MS = 2500;
const HTTP_TOO_MANY_REQUESTS = 429;
const REQUEST_TIMEOUT_MS = 15_000;
/**
 * What one load may spend: 30 pages (about half a minute at the pace above)
 * and, with a slow exchange, 45 seconds before the last page is asked for. A
 * period that needs more is answered in part and marked `truncated`; the next
 * load carries on from where this one stopped.
 */
const MAX_PAGES_PER_LOAD = 30;
const MAX_LOAD_MS = 45_000;
/** Older trades are dropped; longer than the longest period the API accepts. */
const KEEP_SEC = 400 * 86_400;
/** The exchange documents timestamps and ids as integers from 1 to this. */
const MAX_DOCUMENTED_INTEGER = 9_999_999_999;

export type QutradeTrade = {
  id: number;
  /** Unix seconds. */
  timestamp: number;
  /** Price of one coin in the market's quote currency. */
  price: number;
  /** Size of the trade in the quote currency; null when the exchange gave none. */
  quoteVolume: number | null;
};

export type QutradeTradesFailureReason =
  | 'request_failed'
  | 'not_json'
  | 'error_answer'
  | 'unexpected_answer';

/** The exchange could not be read. `detail` is safe to log. */
export class QutradeTradesError extends Error {
  constructor(
    readonly reason: QutradeTradesFailureReason,
    readonly detail: Record<string, unknown> = {}
  ) {
    super(`Qutrade trade history: ${reason}`);
    this.name = 'QutradeTradesError';
  }
}

export type QutradeTradesRequest = {
  /** Base address of the v2 API, without a trailing slash. */
  baseUrl: string;
  /** The market as the exchange writes it, for example `DFCN_USDT`. */
  pair: string;
  /** Start of the period, Unix seconds. */
  fromSec: number;
  /**
   * How old the kept trades may be before the exchange is asked for newer
   * ones. A failure is remembered for the same time, so a failing exchange is
   * asked once per interval and not once per visitor.
   */
  maxAgeMs: number;
};

export type QutradeTradesResult = {
  /** The trades of the period, oldest first. */
  trades: QutradeTrade[];
  /** True when the period holds older trades that are not loaded yet. */
  truncated: boolean;
};

type MarketState = {
  /** Ascending by id. */
  trades: QutradeTrade[];
  /**
   * Every trade from this second on is in `trades` (as of `refreshedAtMs`).
   * Null until the first page has been read.
   */
  completeFromSec: number | null;
  refreshedAtMs: number;
  lastAnswerAtMs: number;
  failure: { atMs: number; error: QutradeTradesError } | null;
  /** Loads of one market run one after the other. */
  queue: Promise<void>;
};

type LoadBudget = { pages: number; deadlineMs: number };

type ExchangeAnswer = { status?: unknown; headers?: unknown; data?: unknown };

type PageFilter = {
  min_timestamp?: number;
  min_id?: number;
  max_id?: number;
};

// One entry per configured market: in a running server that is a single entry.
const markets = new Map<string, MarketState>();

function stateFor(request: QutradeTradesRequest): MarketState {
  const key = `${request.baseUrl}|${request.pair}`;
  let state = markets.get(key);
  if (!state) {
    state = {
      trades: [],
      completeFromSec: null,
      refreshedAtMs: 0,
      lastAnswerAtMs: 0,
      failure: null,
      queue: Promise.resolve(),
    };
    markets.set(key, state);
  }
  return state;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** A short, single-line piece of an answer for the log. */
function excerpt(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  return text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function toDocumentedInteger(value: unknown): number | null {
  const parsed = toNumber(value);
  if (parsed == null || !Number.isInteger(parsed)) return null;
  return parsed >= 1 && parsed <= MAX_DOCUMENTED_INTEGER ? parsed : null;
}

function parseTrade(row: unknown): QutradeTrade | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const record = row as Record<string, unknown>;

  const id = toDocumentedInteger(record.id);
  const timestamp = toDocumentedInteger(record.timestamp);
  const price = toNumber(record.price);
  if (id == null || timestamp == null || price == null || price <= 0) return null;

  const quoteAmount = toNumber(record.quote_amount);
  const baseAmount = toNumber(record.base_amount);
  const quoteVolume =
    quoteAmount != null && quoteAmount >= 0
      ? quoteAmount
      : baseAmount != null && baseAmount >= 0
        ? baseAmount * price
        : null;

  return { id, timestamp, price, quoteVolume };
}

/**
 * Turns one answer of the exchange into trades, newest first. Anything that is
 * not the documented success answer is an error: an answer that is not read as
 * "no trades" just because it holds no trade list.
 */
function parseTradePage(response: ExchangeAnswer, filter: PageFilter): QutradeTrade[] {
  const { data } = response;
  const httpStatus = typeof response.status === 'number' ? response.status : undefined;

  if (data === null || typeof data !== 'object') {
    const headers = (response.headers ?? {}) as Record<string, unknown>;
    const contentType = headers['content-type'];
    throw new QutradeTradesError('not_json', {
      httpStatus,
      contentType: typeof contentType === 'string' ? contentType : undefined,
      bodyStart: excerpt(data),
    });
  }

  const body = data as Record<string, unknown>;
  if (httpStatus !== 200 || body.result !== 'success' || !Array.isArray(body.payload)) {
    const isErrorAnswer = httpStatus !== 200 || body.result === 'error';
    throw new QutradeTradesError(isErrorAnswer ? 'error_answer' : 'unexpected_answer', {
      httpStatus,
      answerCode: toNumber(body.code) ?? undefined,
      answerMessage: excerpt(body.message),
      answerDetails: excerpt(body.details),
    });
  }

  const trades: QutradeTrade[] = [];
  for (const row of body.payload) {
    const parsed = parseTrade(row);
    if (!parsed) {
      throw new QutradeTradesError('unexpected_answer', {
        httpStatus,
        problem: 'a trade without a usable id, time or price',
        trade: excerpt(row),
      });
    }
    trades.push(parsed);
  }
  trades.sort((a, b) => b.id - a.id);

  // Paging relies on the id filters; an answer outside them would be merged as
  // if it were the page that was asked for.
  const newest = trades[0];
  const oldest = trades[trades.length - 1];
  if (
    newest &&
    oldest &&
    ((filter.max_id != null && newest.id > filter.max_id) ||
      (filter.min_id != null && oldest.id < filter.min_id))
  ) {
    throw new QutradeTradesError('unexpected_answer', {
      httpStatus,
      problem: 'trades outside the id range that was asked for',
    });
  }

  return trades;
}

async function askExchange(
  state: MarketState,
  request: QutradeTradesRequest,
  filter: PageFilter,
  pauseMs: number
): Promise<ExchangeAnswer> {
  const wait = state.lastAnswerAtMs + pauseMs - Date.now();
  if (wait > 0) await sleep(wait);

  const params: Record<string, string | number> = { pair: request.pair, field: TRADE_FIELDS };
  if (filter.min_timestamp != null) params.min_timestamp = filter.min_timestamp;
  if (filter.min_id != null) params.min_id = filter.min_id;
  if (filter.max_id != null) params.max_id = filter.max_id;
  params.limit = PAGE_SIZE;

  try {
    return await axios.get(`${request.baseUrl}/trading_history`, {
      params,
      timeout: REQUEST_TIMEOUT_MS,
      // Every answer is examined by the caller, an error status included.
      validateStatus: () => true,
    });
  } catch (error) {
    const failure = (error ?? {}) as { code?: unknown; message?: unknown };
    throw new QutradeTradesError('request_failed', {
      errorCode: typeof failure.code === 'string' ? failure.code : undefined,
      errorMessage: excerpt(failure.message),
    });
  } finally {
    state.lastAnswerAtMs = Date.now();
  }
}

async function requestPage(
  state: MarketState,
  request: QutradeTradesRequest,
  filter: PageFilter
): Promise<QutradeTrade[]> {
  let answer = await askExchange(state, request, filter, PAUSE_AFTER_ANSWER_MS);
  if (answer.status === HTTP_TOO_MANY_REQUESTS) {
    answer = await askExchange(state, request, filter, PAUSE_AFTER_REFUSAL_MS);
  }
  return parseTradePage(answer, filter);
}

/**
 * Reads pages from the newest matching trade towards older ones and hands each
 * page to `onPage`. Returns true when the exchange has no more matching trades,
 * false when the budget of the load ran out first.
 */
async function readPages(
  state: MarketState,
  request: QutradeTradesRequest,
  filter: PageFilter,
  budget: LoadBudget,
  onPage: (page: QutradeTrade[]) => void
): Promise<boolean> {
  let maxId = filter.max_id;
  while (budget.pages > 0 && Date.now() < budget.deadlineMs) {
    budget.pages -= 1;
    const page = await requestPage(state, request, { ...filter, max_id: maxId });
    onPage(page);
    if (page.length < PAGE_SIZE) return true;

    maxId = page[page.length - 1].id - 1;
    if (maxId < (filter.min_id ?? 1)) return true;
  }
  return false;
}

function mergeTrades(kept: QutradeTrade[], page: QutradeTrade[]): QutradeTrade[] {
  if (page.length === 0) return kept;
  const byId = new Map<number, QutradeTrade>();
  for (const trade of kept) byId.set(trade.id, trade);
  for (const trade of page) byId.set(trade.id, trade);
  return [...byId.values()].sort((a, b) => a.id - b.id);
}

/**
 * Reads trades older than the ones kept (or, with nothing kept, from the
 * newest trade) back to `targetFromSec`. Every page is kept as it arrives, so a
 * failure half way does not throw away the pages already read.
 */
async function readBackTo(
  state: MarketState,
  request: QutradeTradesRequest,
  targetFromSec: number,
  budget: LoadBudget
): Promise<void> {
  const oldestKept = state.trades[0];
  if (oldestKept && oldestKept.id <= 1) {
    state.completeFromSec = targetFromSec;
    return;
  }

  const reachedTheEnd = await readPages(
    state,
    request,
    { min_timestamp: targetFromSec, max_id: oldestKept ? oldestKept.id - 1 : undefined },
    budget,
    (page) => {
      if (page.length === 0) return;
      state.trades = mergeTrades(state.trades, page);
      // Ids grow with time, so everything after the oldest second read so far
      // is in; that second itself may continue on the next page.
      state.completeFromSec = page[page.length - 1].timestamp + 1;
    }
  );
  if (reachedTheEnd) state.completeFromSec = targetFromSec;
}

/** Asks only for trades newer than the newest one kept. */
async function readNewer(
  state: MarketState,
  request: QutradeTradesRequest,
  budget: LoadBudget
): Promise<void> {
  const startedAtMs = Date.now();
  const newestKept = state.trades[state.trades.length - 1];
  const newer: QutradeTrade[] = [];
  const reachedTheKept = await readPages(
    state,
    request,
    { min_id: newestKept.id + 1 },
    budget,
    (page) => {
      newer.push(...page);
    }
  );

  if (reachedTheKept) {
    state.trades = mergeTrades(state.trades, newer);
  } else {
    // More new trades than one load may read: a hole would be left between
    // the kept trades and the new ones. Keep the new ones and start over.
    state.trades = mergeTrades([], newer);
    state.completeFromSec = state.trades[0].timestamp + 1;
  }
  state.refreshedAtMs = startedAtMs;
}

async function refresh(state: MarketState, request: QutradeTradesRequest, horizonSec: number): Promise<void> {
  const targetFromSec = Math.max(request.fromSec, horizonSec);
  const budget: LoadBudget = { pages: MAX_PAGES_PER_LOAD, deadlineMs: Date.now() + MAX_LOAD_MS };
  const isStale = Date.now() - state.refreshedAtMs >= request.maxAgeMs;

  if (state.trades.length === 0) {
    // Nothing to page from: read (again) from the newest trade.
    const neverRead = state.completeFromSec == null;
    if (neverRead || isStale || targetFromSec < (state.completeFromSec as number)) {
      const startedAtMs = Date.now();
      await readBackTo(state, request, Math.min(targetFromSec, state.completeFromSec ?? targetFromSec), budget);
      state.refreshedAtMs = startedAtMs;
    }
    return;
  }

  if (isStale) await readNewer(state, request, budget);
  if (targetFromSec < (state.completeFromSec as number)) {
    await readBackTo(state, request, targetFromSec, budget);
  }
}

function dropOlderThan(state: MarketState, horizonSec: number): void {
  const oldestKept = state.trades[0];
  if (oldestKept && oldestKept.timestamp < horizonSec) {
    state.trades = state.trades.filter((trade) => trade.timestamp >= horizonSec);
  }
  if (state.completeFromSec != null && state.completeFromSec < horizonSec) {
    state.completeFromSec = horizonSec;
  }
}

async function load(state: MarketState, request: QutradeTradesRequest): Promise<QutradeTradesResult> {
  if (state.failure && Date.now() - state.failure.atMs < request.maxAgeMs) {
    throw state.failure.error;
  }

  const horizonSec = Math.floor(Date.now() / 1000) - KEEP_SEC;
  try {
    await refresh(state, request, horizonSec);
    state.failure = null;
  } catch (error) {
    const failure =
      error instanceof QutradeTradesError
        ? error
        : new QutradeTradesError('request_failed', { errorMessage: excerpt((error as Error)?.message) });
    state.failure = { atMs: Date.now(), error: failure };
    logger.warn('Qutrade trade history request failed', { reason: failure.reason, ...failure.detail });
    throw failure;
  } finally {
    dropOlderThan(state, horizonSec);
  }

  const { fromSec } = request;
  return {
    trades: state.trades
      .filter((trade) => trade.timestamp >= fromSec)
      .sort((a, b) => a.timestamp - b.timestamp || a.id - b.id),
    truncated: state.completeFromSec == null || fromSec < state.completeFromSec,
  };
}

/**
 * The trades of one market from `fromSec` until now. Rejects with a
 * `QutradeTradesError` when the exchange cannot be read; an empty list means
 * the exchange answered and nobody traded in the period.
 */
export function loadQutradeTrades(request: QutradeTradesRequest): Promise<QutradeTradesResult> {
  const state = stateFor(request);
  const run = state.queue.then(() => load(state, request));
  state.queue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}
