import { Link, useParams } from 'react-router-dom';
import { fetchTransaction } from '../services/api';
import type { TxView } from '../types/api';
import ChainLockBadge from '../components/ui/ChainLockBadge';
import CopyButton from '../components/ui/CopyButton';
import StatePanel from '../components/ui/StatePanel';
import TransactionDetail from '../components/flow/TransactionDetail';
import { classifyTransaction, getErrorMessage, isNotFoundError } from '../components/flow/flowModel';
import { confirmationsText } from '../components/flow/txDetailModel';
import { useChainRecord, type ChainRecord } from '../hooks/useChainRecord';
import { formatNumber } from '../utils/formatters';
import './PageStyles.css';
import '../components/flow/txDetail.css';

/** The title with the type, the confirmations, and the transaction ID with its copy button: each said once. */
function TransactionHeading({ txid, tx }: { txid: string; tx: ChainRecord<TxView> | undefined }) {
  const kind = tx ? classifyTransaction(tx) : null;
  // The count of a replaced transaction is from the chain that held it: it is not shown any more.
  const confirmations = tx?.replaced
    ? 'Not in the current chain'
    : tx ? confirmationsText(tx.confirmations, formatNumber) : null;
  const shownId = tx?.txid || txid;
  return (
    <div className="page-header tx-heading">
      <div className="tx-head">
        <div className="tx-head-title">
          <h1 className="page-title">Transaction</h1>
          {kind && <span className={`badge ${kind.tone !== 'neutral' ? kind.tone : ''}`}>{kind.label}</span>}
          {tx?.isDonation && <span className="badge donate">Donate</span>}
        </div>
        {confirmations && (
          <div className="chain-status">
            <p className={`tx-confirmations${tx?.replaced || tx?.confirmations === 0 ? ' unconfirmed' : ''}`}>
              <span className="tx-confirmations-dot" aria-hidden="true" />
              {confirmations}
            </p>
            {/* The lock of a replaced transaction was that of the block that held it: it is not shown any more. */}
            {!tx?.replaced && <ChainLockBadge locked={tx?.chainLocked} />}
          </div>
        )}
      </div>
      <div className="tx-id">
        <span className="tx-id-label">TX ID</span>
        <span className="tx-id-value">{shownId}</span>
        <CopyButton value={shownId} label="transaction ID" />
      </div>
    </div>
  );
}

function TransactionView({ txid }: { txid: string }) {
  const txQuery = useChainRecord({ queryKey: ['tx', txid], queryFn: () => fetchTransaction(txid) });
  const tx = txQuery.data;

  let body;
  if (txQuery.isPending) {
    body = <StatePanel title="Loading transaction..." />;
  } else if (tx) {
    // A refresh that fails after a new block keeps the transaction on screen; the states below
    // are for a page without one.
    body = (
      <>
        {tx.replaced && (
          <p className="replaced-note" role="status">
            The block that held this transaction was replaced. It may be included again in a later block.
          </p>
        )}
        <TransactionDetail tx={tx} />
      </>
    );
  } else if (isNotFoundError(txQuery.error)) {
    body = (
      <StatePanel
        title="Transaction not found"
        description="This transaction is not in the explorer's index. It may not be synced yet."
        action={<Link to="/txs" className="btn btn-secondary">Latest Transactions</Link>}
      />
    );
  } else {
    body = (
      <StatePanel
        tone="danger"
        title="Transaction could not be loaded"
        description={getErrorMessage(txQuery.error, 'Transaction details could not be loaded.')}
      />
    );
  }

  return (
    <>
      <TransactionHeading txid={txid} tx={tx} />
      {body}
    </>
  );
}

export default function TransactionPage() {
  const txid = useParams().txid ?? '';

  return (
    <div className="fade-in tx-page">
      {/* A new txid gets a fresh view (and a fresh copy button), so nothing of the previous
          transaction, its "Copied" note included, shows under the new address. */}
      <TransactionView key={txid} txid={txid} />
    </div>
  );
}
