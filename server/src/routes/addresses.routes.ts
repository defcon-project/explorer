import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { config } from '../config';
import { addressTxFilterSchema, addressTxQuery } from '../domain/transactions/addressTxFilter';
import { Address } from '../models/Address';
import { Transaction } from '../models/Transaction';
import { getChainTip } from '../services/chainTip.service';
import { withCachePolicy } from '../middleware/cachePolicy';
import { normalizeAddressAmounts, normalizeTransactionAmounts, satToCoin, satToString, type SatLike } from '../utils/amounts';
import { resolveRequestIp } from '../utils/requestIp';
import {
  addressParamSchema,
  firstValidationIssueMessage,
  parsePaginationQuery,
  sendInternalError,
  sendValidationError,
} from '../utils/validation';

const router = Router();

// An output can belong to several addresses, and the address index credits each of them in full. The
// page of any of them has to find its own address in the list; consensus allows 20 keys per output.
const MAX_OUTPUT_ADDRESSES = 20;

// The address page shows each transaction's input total, fee, label and output types from
// this list, so the projection must keep the same stored fields that /api/tx/:txid returns.
const ADDRESS_TX_LIST_PROJECTION = {
  txid: 1,
  blockheight: 1,
  blocktime: 1,
  isCoinbase: 1,
  txType: 1,
  totalValueInSat: 1,
  totalValueOutSat: 1,
  feeSat: 1,
  'vin.address': 1,
  'vin.valueSat': 1,
  'vout.valueSat': 1,
  'vout.scriptPubKey.type': 1,
  'vout.scriptPubKey.addresses': { $slice: MAX_OUTPUT_ADDRESSES },
};

// A filtered list may have to look at every transaction of the address, so one visitor may ask for
// fewer of them than of the plain list.
const filteredListLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: false,
  legacyHeaders: false,
  keyGenerator: (req) => resolveRequestIp(req, config.rateLimit.ipHeaders),
  skip: ({ query }) => !query.kind && !query.from && !query.to,
});

function withTxConfirmations<T extends { blockheight: number; confirmations?: number }>(
  tx: T,
  bestHeight: number
): T {
  (tx as Record<string, unknown>).confirmations = Math.max(0, bestHeight - tx.blockheight + 1);
  return tx;
}

router.get('/:address', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const paramParsed = addressParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paramParsed.error));
    }

    const { address } = paramParsed.data;
    const addr = await Address.findOne({ address }).lean<Record<string, unknown>>();
    if (!addr) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Address not found' } });
    }
    res.json({ success: true, data: normalizeAddressAmounts(addr) });
  } catch (error) {
    sendInternalError(res, 'Failed to fetch address', error);
  }
});

router.get('/:address/balance', withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const paramParsed = addressParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paramParsed.error));
    }
    const { address } = paramParsed.data;
    const addr = await Address.findOne({ address })
      .select({ balanceSat: 1, totalReceivedSat: 1, totalSentSat: 1, txCount: 1 })
      .lean<{ balanceSat: SatLike; totalReceivedSat: SatLike; totalSentSat: SatLike; txCount: number }>();
    if (!addr) {
      return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: 'Address not found' } });
    }
    res.json({
      success: true,
      data: {
        address,
        balanceSat: satToString(addr.balanceSat),
        balance: satToCoin(addr.balanceSat),
        totalReceivedSat: satToString(addr.totalReceivedSat),
        totalReceived: satToCoin(addr.totalReceivedSat),
        totalSentSat: satToString(addr.totalSentSat),
        totalSent: satToCoin(addr.totalSentSat),
        txCount: addr.txCount,
      },
    });
  } catch (error) {
    sendInternalError(res, 'Failed to fetch balance', error);
  }
});

router.get('/:address/txs', filteredListLimiter, withCachePolicy('short'), async (req: Request, res: Response) => {
  try {
    const paramParsed = addressParamSchema.safeParse(req.params);
    if (!paramParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paramParsed.error));
    }
    const { address } = paramParsed.data;

    const paginationParsed = parsePaginationQuery(req.query as Record<string, unknown>, {
      page: 1,
      limit: 20,
    });
    if (!paginationParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(paginationParsed.error));
    }
    const { page, limit } = paginationParsed.data;
    const skip = (page - 1) * limit;

    const filterParsed = addressTxFilterSchema.safeParse({ kind: req.query.kind, from: req.query.from, to: req.query.to });
    if (!filterParsed.success) {
      return sendValidationError(res, firstValidationIssueMessage(filterParsed.error));
    }
    // A transaction that was stored before its addresses were listed on it is found by its inputs and outputs.
    const indexed = (await Transaction.exists({ involvedAddresses: address })) != null;
    const { query, options } = addressTxQuery(address, filterParsed.data, indexed);
    const [txs, total, tip] = await Promise.all([
      Transaction.find(query, null, options)
        .sort({ blockheight: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .select(ADDRESS_TX_LIST_PROJECTION)
        .lean(),
      Transaction.countDocuments(query, options),
      getChainTip(),
    ]);

    const bestHeight = tip.height;
    const data = txs.map((tx) =>
      withTxConfirmations(normalizeTransactionAmounts(tx, { maxVoutAddresses: MAX_OUTPUT_ADDRESSES }), bestHeight)
    );

    res.json({
      success: true,
      data,
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    });
  } catch (error) {
    sendInternalError(res, 'Failed to fetch transactions', error);
  }
});

export default router;
