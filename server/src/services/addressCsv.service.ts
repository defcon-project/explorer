import { ADDRESS_CSV_MAX_ROWS } from '@defcon/shared';
import { addressTxKind, addressTxQuery, type AddressTxFilter } from '../domain/transactions/addressTxFilter';
import { Transaction } from '../models/Transaction';
import { exactSat } from '../utils/blockRoles';
import { csvCoins, csvText } from '../utils/csv';

/**
 * The transactions of an address as a CSV file, one line each, newest first: what the address got
 * from the transaction, what it put in, and the difference. Without a filter the differences of all
 * its transactions add up to its balance.
 */

const HEADER = ['time_utc', 'block', 'txid', 'kind', 'received_dfcn', 'sent_dfcn', 'net_dfcn'];
/** Read from the database, and sent, at a time. */
const BATCH = 500;

const PROJECTION = {
  _id: 0, txid: 1, blockheight: 1, blocktime: 1, isCoinbase: 1, 'vin.address': 1, 'vin.valueSat': 1,
  'vout.valueSat': 1, 'vout.scriptPubKey.addresses': 1, 'vout.scriptPubKey.hex': 1,
};

type Part = { valueSat?: unknown } | null;
interface StoredTx {
  txid: string;
  blockheight: number;
  blocktime: number;
  isCoinbase?: boolean;
  vin?: Array<(Part & { address?: string }) | null> | null;
  vout?: Array<(Part & { scriptPubKey?: { addresses?: string[]; hex?: string } | null }) | null> | null;
}

/** What the parts add up to; null when the amount of one of them is not known. */
function sumOf(parts: Part[]): bigint | null {
  let sum: bigint | null = 0n;
  for (const part of parts) {
    const amount = exactSat(part?.valueSat);
    sum = sum == null || amount == null ? null : sum + amount;
  }
  return sum;
}

/** One line of the file. An amount that is not known is an empty cell, never a guess. */
export function addressCsvRow(tx: StoredTx, address: string): string {
  const inputs = (tx.vin ?? []).filter((input) => input?.address === address);
  const outputs = (tx.vout ?? []).filter((output) => output?.scriptPubKey?.addresses?.includes(address));
  const [putIn, gotBack] = [sumOf(inputs), sumOf(outputs)];
  const kind = addressTxKind(tx, { spent: inputs.length > 0, putIn: putIn ?? 0n, gotBack: gotBack ?? 0n });
  return [
    new Date(tx.blocktime * 1000).toISOString(),
    String(tx.blockheight),
    csvText(tx.txid),
    kind,
    csvCoins(gotBack),
    csvCoins(putIn),
    csvCoins(putIn == null || gotBack == null ? null : gotBack - putIn),
  ].join(',');
}

export interface AddressCsv {
  /** How many transactions match, also those the file has no room for. */
  total: number;
  truncated: boolean;
  /** The file in pieces, read from the database as they are asked for. */
  chunks: AsyncGenerator<string>;
}

export async function addressCsv(address: string, filter: AddressTxFilter): Promise<AddressCsv> {
  const indexed = (await Transaction.exists({ involvedAddresses: address })) != null;
  const { query, options } = addressTxQuery(address, filter, indexed);
  const total = await Transaction.countDocuments(query, options);
  const truncated = total > ADDRESS_CSV_MAX_ROWS;

  async function* chunks() {
    yield `${HEADER.join(',')}\r\n`;
    const cursor = Transaction.find(query, null, options)
      .sort({ blockheight: -1, _id: -1 })
      .limit(ADDRESS_CSV_MAX_ROWS)
      .select(PROJECTION)
      .lean<StoredTx>()
      .cursor({ batchSize: BATCH });
    try {
      let lines: string[] = [];
      for (let tx = await cursor.next(); tx != null; tx = await cursor.next()) {
        lines.push(addressCsvRow(tx as unknown as StoredTx, address));
        if (lines.length < BATCH) continue;
        yield `${lines.join('\r\n')}\r\n`;
        lines = [];
      }
      if (lines.length > 0) yield `${lines.join('\r\n')}\r\n`;
      // In the first cell of a line of its own, with the empty cells a spreadsheet expects after it.
      if (truncated) {
        const [held, all] = [ADDRESS_CSV_MAX_ROWS, total].map((count) => count.toLocaleString('en-US'));
        yield `${csvText(`Only the newest ${held} of ${all} transactions are in this file. Choose a shorter period for the others.`)}${','.repeat(HEADER.length - 1)}\r\n`;
      }
    } finally {
      // Also when the visitor goes away in the middle of the download.
      await cursor.close();
    }
  }
  return { total, truncated, chunks: chunks() };
}
