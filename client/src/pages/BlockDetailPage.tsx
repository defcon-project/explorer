import { useParams, Link } from 'react-router-dom';
import {
  HiOutlineCube,
  HiOutlineChevronLeft,
  HiOutlineChevronRight,
  HiOutlineClock,
  HiOutlineArrowTrendingUp,
} from 'react-icons/hi2';
import { fetchBlock, fetchBlockTxs } from '../services/api';
import { useChainRecord } from '../hooks/useChainRecord';
import { usePagedQuery } from '../hooks/usePagedQuery';
import BlockRoleRows from '../components/BlockRoleRows';
import { formatNumber, truncateHash, formatAge, formatDate, formatBytes, formatCoin } from '../utils/formatters';
import { blockPath, txPath } from '../utils/routes';
import ChainLockBadge from '../components/ui/ChainLockBadge';
import CopyButton from '../components/ui/CopyButton';
import StatePanel from '../components/ui/StatePanel';
import Pager from '../components/ui/Pager';
import RefreshFailedNote from '../components/ui/RefreshFailedNote';
import { getErrorMessage, isNotFoundError } from '../components/flow/flowModel';
import './PageStyles.css';

export default function BlockDetailPage() {
  const { hashOrHeight } = useParams();
  // The previous/next links stay on this route. A new block gets a fresh view, so the previous
  // block's details or transactions never show under the new block's address while it loads.
  return <BlockDetailView key={hashOrHeight ?? ''} hashOrHeight={hashOrHeight} />;
}

function BlockDetailView({ hashOrHeight }: { hashOrHeight: string | undefined }) {
  const blockKey = hashOrHeight || '0';
  const limit = 20;

  const { data: block, isLoading: loading, error } = useChainRecord({
    queryKey: ['block', hashOrHeight],
    queryFn: () => fetchBlock(blockKey),
    enabled: !!hashOrHeight,
  });
  const txList = usePagedQuery({
    queryKey: (page) => ['block-txs', hashOrHeight, page, limit],
    queryFn: (page) => fetchBlockTxs(blockKey, page, limit),
    pagesOf: (answer) => answer.pagination?.pages,
    enabled: !!hashOrHeight,
  });
  const txs = txList.answer?.data || [];

  if (loading) {
    return (
      <div className="fade-in">
        <StatePanel title="Loading block..." />
      </div>
    );
  }

  // A refresh that fails after a new block keeps the block on screen; these states are for a page
  // without one. "Not found" is the server's answer about this block; any other failure says
  // nothing about it.
  if (!block) {
    return (
      <div className="fade-in">
        {!error || isNotFoundError(error) ? (
          <StatePanel
            title="Block not found"
            description={`Block "${hashOrHeight ?? ''}" was not found. It may not be synced yet.`}
            action={<Link to="/blocks" className="btn btn-secondary">Browse Blocks</Link>}
          />
        ) : (
          <StatePanel
            tone="danger"
            title="Block could not be loaded"
            description={getErrorMessage(error, 'Block details could not be loaded.')}
          />
        )}
      </div>
    );
  }

  return (
    <div className="fade-in">
      {/* The title starts at the left edge, as on every other page; the neighbouring blocks follow it. */}
      <div className="page-header block-header">
        <h1 className="page-title">
          <HiOutlineCube /> Block #{formatNumber(block.height)}
        </h1>
        {(block.height > 0 || block.nextblockhash) && (
          <nav className="block-nav" aria-label="Neighbouring blocks">
            {block.height > 0 && (
              <Link to={blockPath(block.height - 1)} className="btn btn-sm btn-secondary">
                <HiOutlineChevronLeft /> Block #{formatNumber(block.height - 1)}
              </Link>
            )}
            {block.nextblockhash && (
              <Link to={blockPath(block.height + 1)} className="btn btn-sm btn-secondary">
                Block #{formatNumber(block.height + 1)} <HiOutlineChevronRight />
              </Link>
            )}
          </nav>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h2 className="card-title"><HiOutlineCube /> Block Details</h2>
          {block.replaced ? (
            // What the server said of this block, its lock included, was said of the chain that held it.
            <span className="badge warning">Not in the current chain</span>
          ) : (
            <div className="chain-status">
              <ChainLockBadge locked={block.chainLocked} />
              <span className="badge success">{block.confirmations} Confirmations</span>
            </div>
          )}
        </div>
        {block.replaced && (
          <p className="replaced-note" role="status">
            This block was replaced by another one. Its transactions may be included again in a later block.
          </p>
        )}
        <div className="detail-grid">
          <div className="detail-row">
            <div className="detail-label">Hash</div>
            <div className="detail-value detail-value-copy">
              <span className="detail-value-id">{block.hash}</span>
              <CopyButton value={block.hash} label="block hash" />
            </div>
          </div>
          <div className="detail-row">
            <div className="detail-label"><HiOutlineClock /> Timestamp</div>
            <div className="detail-value">{formatDate(block.time)} ({formatAge(block.time)})</div>
          </div>
          <BlockRoleRows block={block} />
          <div className="detail-row">
            <div className="detail-label">Height</div>
            <div className="detail-value">{formatNumber(block.height)}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label">Transactions</div>
            <div className="detail-value">{block.nTx}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label"><HiOutlineArrowTrendingUp /> Difficulty</div>
            <div className="detail-value">{formatNumber(block.difficulty, 4)}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label">Size</div>
            <div className="detail-value">{formatBytes(block.size)}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label">Version</div>
            <div className="detail-value">0x{block.version.toString(16)}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label">Merkle Root</div>
            <div className="detail-value" style={{ fontSize: '0.8rem' }}>{block.merkleroot}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label">Nonce</div>
            <div className="detail-value">{formatNumber(block.nonce)}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label">Bits</div>
            <div className="detail-value">{block.bits}</div>
          </div>
          <div className="detail-row">
            <div className="detail-label">Block Reward</div>
            <div className="detail-value value-highlight">{formatCoin(Number(block.reward || 0))} DFCN</div>
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: '1.5rem' }}>
        <div className="card-header">
          <h2 className="card-title">Transactions ({block.nTx})</h2>
        </div>
        {!block.replaced && txList.staleSince != null && <RefreshFailedNote since={txList.staleSince} />}
        {block.replaced ? (
          // The server lists nothing for a block it no longer has; that is not an empty block.
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            The transactions of a replaced block are not listed.
          </div>
        ) : txList.isLoading ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            Loading transactions...
          </div>
        ) : txList.error ? (
          // A request that failed says nothing about the block's transactions: it is not an empty list.
          <StatePanel
            tone="danger"
            title="Transactions could not be loaded"
            description={getErrorMessage(txList.error, 'The request for this page failed.')}
            action={
              <button type="button" className="btn btn-secondary" onClick={txList.retry}>
                Try again
              </button>
            }
          />
        ) : txs.length === 0 ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            No transactions found in this block.
          </div>
        ) : (
          <div className="table-wrapper" aria-busy={txList.loadingPage != null}>
            <table>
              <thead>
                <tr>
                  <th>TX Hash</th>
                  <th>Value Out</th>
                  <th>Fee</th>
                  <th>Size</th>
                </tr>
              </thead>
              <tbody>
                {txs.map((tx) => (
                  <tr key={tx.txid}>
                    <td>
                      <Link to={txPath(tx.txid)} className="hash mono">
                        {truncateHash(tx.txid, 16)}
                      </Link>
                      {tx.isDonation && (
                        <span className="badge donate" style={{ marginLeft: '0.45rem' }}>
                          ❤ Donate
                        </span>
                      )}
                    </td>
                    <td className="mono">
                      {tx.isDonation && (tx.donationAmount || 0) > 0 ? (
                        <>
                          ❤ Donated {formatCoin(Number(tx.donationAmount || 0))} DFCN
                          <div className="text-muted" style={{ fontSize: '0.74rem', marginTop: '0.15rem' }}>
                            Total out: {formatCoin(Number(tx.totalValueOut || 0))} DFCN
                          </div>
                        </>
                      ) : (
                        `${formatCoin(Number(tx.totalValueOut || 0))} DFCN`
                      )}
                    </td>
                    <td className="mono text-muted">{formatCoin(Number(tx.fee || 0))} DFCN</td>
                    <td>{formatBytes(tx.size)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {!block.replaced && (
          <Pager page={txList.page} pages={txList.pages} onPage={txList.goTo} label="Transaction pages" loadingPage={txList.loadingPage} />
        )}
      </div>
    </div>
  );
}
