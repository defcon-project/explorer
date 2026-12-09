import { Link } from 'react-router-dom';
import { HiOutlineBanknotes } from 'react-icons/hi2';
import { fetchTransactionsCursor, type TransactionsCursor } from '../services/api';
import { formatAge, formatCoin, formatNumber, truncateHash } from '../utils/formatters';
import { useCursorPages } from '../hooks/useCursorPages';
import CursorPager from '../components/ui/CursorPager';
import StatePanel from '../components/ui/StatePanel';
import { getErrorMessage } from '../components/flow/flowModel';
import './PageStyles.css';
import { blockPath, txPath } from '../utils/routes';

const LIMIT = 20;

type TransactionsAnswer = Awaited<ReturnType<typeof fetchTransactionsCursor>>;

/** The cursor of the page after this answer; the server may send the height as a number or as digits. */
function nextTransactionsCursor(answer: TransactionsAnswer): TransactionsCursor | null {
  if (answer.cursor?.hasMore !== true) return null;
  const rawHeight = answer.cursor.next?.cursorBlockheight;
  const rawId = answer.cursor.next?.cursorId;
  const cursorBlockheight =
    typeof rawHeight === 'number'
      ? rawHeight
      : typeof rawHeight === 'string' && /^\d+$/.test(rawHeight)
        ? Number.parseInt(rawHeight, 10)
        : null;
  const cursorId = typeof rawId === 'string' && rawId ? rawId : null;
  return cursorBlockheight != null && cursorId != null ? { cursorBlockheight, cursorId } : null;
}

interface ListedTransaction {
  txid: string;
  blockheight: number;
  blocktime: number;
  totalValueOut: number;
  donationAmount?: number;
  fee: number;
  isCoinbase: boolean;
  isDonation?: boolean;
}

export default function TransactionsPage() {
  const pages = useCursorPages<TransactionsCursor, TransactionsAnswer>({
    queryKey: (cursor) => ['txs-cursor', LIMIT, cursor?.cursorBlockheight ?? null, cursor?.cursorId ?? null],
    queryFn: (cursor) => fetchTransactionsCursor(LIMIT, cursor),
    nextCursor: nextTransactionsCursor,
  });
  const txs = (pages.answer?.data || []) as ListedTransaction[];

  return (
    <div className="fade-in">
      <div className="page-header">
        <h1 className="page-title">
          <HiOutlineBanknotes /> Latest DEFCON Transactions
        </h1>
        <p className="page-subtitle">Browse recent on-chain transactions</p>
      </div>

      <div className="card">
        {pages.isLoading ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            Loading transactions...
          </div>
        ) : pages.error ? (
          // A request that failed says nothing about the chain: it is not an empty list.
          <StatePanel
            tone="danger"
            title="Transactions could not be loaded"
            description={getErrorMessage(pages.error, 'The request for this page failed.')}
            action={
              <button type="button" className="btn btn-secondary" onClick={pages.retry}>
                Try again
              </button>
            }
          />
        ) : txs.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            No transactions found yet.
          </div>
        ) : (
          <div className="table-wrapper" aria-busy={pages.loadingPage != null}>
            <table>
              <thead>
                <tr>
                  <th>TX Hash</th>
                  <th>Block</th>
                  <th>Age</th>
                  <th>Value Out</th>
                  <th>Fee</th>
                  <th>Type</th>
                </tr>
              </thead>
              <tbody>
                {txs.map((tx) => (
                  <tr key={tx.txid}>
                    <td>
                      <Link to={txPath(tx.txid)} className="hash mono">
                        {truncateHash(tx.txid, 12)}
                      </Link>
                      {tx.isDonation && (
                        <span className="badge donate" style={{ marginLeft: '0.45rem' }}>
                          ❤ Donate
                        </span>
                      )}
                    </td>
                    <td>
                      <Link to={blockPath(tx.blockheight)} className="hash">
                        #{formatNumber(tx.blockheight)}
                      </Link>
                    </td>
                    <td className="text-muted">{formatAge(tx.blocktime)}</td>
                    <td className="mono">
                      {tx.isDonation && (tx.donationAmount || 0) > 0 ? (
                        <>
                          ❤ Donated {formatCoin(tx.donationAmount || 0)} DFCN
                          <div className="text-muted" style={{ fontSize: '0.74rem', marginTop: '0.15rem' }}>
                            Total out: {formatCoin(tx.totalValueOut || 0)} DFCN
                          </div>
                        </>
                      ) : (
                        `${formatCoin(tx.totalValueOut || 0)} DFCN`
                      )}
                    </td>
                    <td className="mono text-muted">{formatCoin(tx.fee || 0)} DFCN</td>
                    <td>
                      {tx.isCoinbase ? <span className="badge">Block Reward</span> : <span className="text-muted">Regular</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pages.hasPager && (
          <CursorPager
            label="Transaction pages"
            page={pages.page}
            loadingPage={pages.loadingPage}
            canGoBack={pages.canGoBack}
            canGoNext={pages.canGoNext}
            onBack={pages.goBack}
            onNext={pages.goNext}
          />
        )}
      </div>
    </div>
  );
}
