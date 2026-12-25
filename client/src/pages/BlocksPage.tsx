import { Link } from 'react-router-dom';
import { HiOutlineCube } from 'react-icons/hi2';
import { fetchBlocksCursor, type BlocksCursor } from '../services/api';
import { formatAge, formatNumber, truncateHash } from '../utils/formatters';
import { useCursorPages } from '../hooks/useCursorPages';
import ChainLockBadge from '../components/ui/ChainLockBadge';
import CursorPager from '../components/ui/CursorPager';
import OwnLabel from '../components/ui/OwnLabel';
import StatePanel from '../components/ui/StatePanel';
import { getErrorMessage } from '../components/flow/flowModel';
import './PageStyles.css';
import { addressPath, blockPath } from '../utils/routes';

const LIMIT = 20;

type BlocksAnswer = Awaited<ReturnType<typeof fetchBlocksCursor>>;

/** The cursor of the page after this answer; the server may send the height as a number or as digits. */
function nextBlocksCursor(answer: BlocksAnswer): BlocksCursor | null {
  if (answer.cursor?.hasMore !== true) return null;
  const raw = answer.cursor.next?.cursorHeight;
  if (typeof raw === 'number') return { cursorHeight: raw };
  if (typeof raw === 'string' && /^\d+$/.test(raw)) return { cursorHeight: Number.parseInt(raw, 10) };
  return null;
}

export default function BlocksPage() {
  const pages = useCursorPages<BlocksCursor, BlocksAnswer>({
    queryKey: (cursor) => ['blocks-cursor', LIMIT, cursor?.cursorHeight ?? null],
    queryFn: (cursor) => fetchBlocksCursor(LIMIT, cursor),
    nextCursor: nextBlocksCursor,
  });
  const blocks = pages.answer?.data || [];

  return (
    <div className="fade-in">
      <div className="page-header">
        <h1 className="page-title">
          <HiOutlineCube /> Latest DeFCoN Blocks
        </h1>
        <p className="page-subtitle">Browse all blocks on the DeFCoN blockchain</p>
      </div>

      <div className="card">
        {pages.isLoading ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>Loading blocks...</div>
        ) : pages.error ? (
          // A request that failed says nothing about the chain: it is not an empty list.
          <StatePanel
            tone="danger"
            title="Blocks could not be loaded"
            description={getErrorMessage(pages.error, 'The request for this page failed.')}
            action={
              <button type="button" className="btn btn-secondary" onClick={pages.retry}>
                Try again
              </button>
            }
          />
        ) : blocks.length === 0 ? (
          <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            No blocks available yet.
          </div>
        ) : (
          <div className="table-wrapper" aria-busy={pages.loadingPage != null}>
            <table>
              <thead>
                <tr>
                  <th>Height</th>
                  <th>Hash</th>
                  <th>Age</th>
                  <th>Txs</th>
                  <th>Difficulty</th>
                  <th>Value Out</th>
                  <th>Producer</th>
                  <th>ChainLock</th>
                </tr>
              </thead>
              <tbody>
                {blocks.map((block) => (
                  <tr key={block.height}>
                    <td>
                      <Link to={blockPath(block.height)} className="hash">
                        {formatNumber(block.height)}
                      </Link>
                    </td>
                    <td>
                      <Link to={blockPath(block.hash)} className="hash mono">
                        {truncateHash(block.hash, 12)}
                      </Link>
                    </td>
                    <td className="text-muted">{formatAge(block.time)}</td>
                    <td>{block.nTx}</td>
                    <td className="mono">{formatNumber(block.difficulty, 2)}</td>
                    <td className="mono">{formatNumber(block.totalValueOut || 0, 2)} DFCN</td>
                    {/* The staker (or premine miner) read from the chain; minedBy is the masternode the block paid. */}
                    <td className="mono">
                      {block.producer ? (
                        <>
                          <Link to={addressPath(block.producer.address)} className="hash mono" title={block.producer.address}>
                            {truncateHash(block.producer.address, 12)}
                          </Link>
                          <OwnLabel id={block.producer.address} />
                        </>
                      ) : (
                        <span className="text-muted">Unknown</span>
                      )}
                    </td>
                    {/* Without an answer from the server the cell says so: it is not "not locked". */}
                    <td>
                      {typeof block.chainLocked === 'boolean' ? (
                        <ChainLockBadge locked={block.chainLocked} />
                      ) : (
                        <span className="text-muted">Unknown</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {pages.hasPager && (
          <CursorPager
            label="Block pages"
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
