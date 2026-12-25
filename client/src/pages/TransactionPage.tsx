import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { fetchTransaction } from '../services/api';
import type { TxView } from '../types/api';
import ChainLockBadge from '../components/ui/ChainLockBadge';
import CopyButton from '../components/ui/CopyButton';
import StatePanel from '../components/ui/StatePanel';
import TransactionDetail from '../components/flow/TransactionDetail';
import TxLiveStatus from '../components/flow/TxLiveStatus';
import { classifyTransaction, getErrorMessage, isNotFoundError } from '../components/flow/flowModel';
import { specialTxView } from '../components/flow/specialTxModel';
import { confirmationsText } from '../components/flow/txDetailModel';
import { afterNotFound, hasInputsAndOutputs, notFoundNode, txLiveView, type TxLiveView } from '../components/flow/txLiveModel';
import { useAutoRefresh } from '../context/AutoRefreshContext';
import { useChainRecord, type ChainRecord } from '../hooks/useChainRecord';
import { formatNumber } from '../utils/formatters';
import './PageStyles.css';
import '../components/flow/txDetail.css';

// A waiting transaction is asked for again on its own, so the page also notices when the node
// can no longer be asked. The realtime connection announces every change; without it the page asks
// more often.
const WAITING_TX_REFRESH_MS = 15_000;
const WAITING_TX_REFRESH_WITHOUT_REALTIME_MS = 5_000;

/** The title with the type, the confirmations, and the transaction ID with its copy button: each said once. */
function TransactionHeading({ txid, tx, live }: { txid: string; tx: ChainRecord<TxView> | undefined; live: TxLiveView | null }) {
  // A waiting transaction can arrive without its inputs and outputs: its type is then not known.
  const kind = tx && hasInputsAndOutputs(tx) ? classifyTransaction(tx) : null;
  // A special transaction goes by its own name: its inputs and outputs only pay the fee, or there are none.
  const specialName = specialTxView(tx?.special, formatNumber)?.badge;
  // The count of a replaced transaction is from the chain that held it: it is not shown any more.
  // A waiting one has no count yet: the heading says where it is.
  const confirmations = tx?.replaced
    ? 'Not in the current chain'
    : live?.headline ?? (tx ? confirmationsText(tx.confirmations, formatNumber) : null);
  const shownId = tx?.txid || txid;
  return (
    <div className="page-header tx-heading">
      <div className="tx-head">
        <div className="tx-head-title">
          <h1 className="page-title">Transaction</h1>
          {specialName ? (
            <span className="badge">{specialName}</span>
          ) : (
            kind && <span className={`badge ${kind.tone !== 'neutral' ? kind.tone : ''}`}>{kind.label}</span>
          )}
          {tx?.isDonation && <span className="badge donate">Donate</span>}
        </div>
        {confirmations && (
          <div className="chain-status">
            <p className={`tx-confirmations${tx?.replaced || tx?.pending || tx?.confirmations === 0 ? ' unconfirmed' : ''}`}>
              <span className="tx-confirmations-dot" aria-hidden="true" />
              {confirmations}
            </p>
            {/* The lock of a replaced transaction was that of the block that held it: it is not shown any more. */}
            {!tx?.replaced && !tx?.pending && <ChainLockBadge locked={tx?.chainLocked} />}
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
  const { realtimeConnected } = useAutoRefresh();
  // The last "not found" answer of a page without a transaction. It stays on screen while the
  // page asks again: the query itself forgets it for the time of each request.
  const [lastNotFound, setLastNotFound] = useState<unknown>(null);
  const txQuery = useChainRecord<TxView>({
    queryKey: ['tx', txid],
    queryFn: () => fetchTransaction(txid),
    whenGone: afterNotFound,
    refetchInterval: (record) => {
      // A waiting transaction, and one the server does not have: it may be on its way.
      const followed = record ? record.pending === true : lastNotFound != null;
      if (!followed) return false;
      return realtimeConnected ? WAITING_TX_REFRESH_MS : WAITING_TX_REFRESH_WITHOUT_REALTIME_MS;
    },
  });
  const tx = txQuery.data;
  const live = tx ? txLiveView(tx, formatNumber) : null;
  const notFoundNow = !tx && isNotFoundError(txQuery.error) ? txQuery.error : null;
  const answered = tx != null || txQuery.isError;
  useEffect(() => {
    if (answered) setLastNotFound(notFoundNow);
  }, [answered, notFoundNow]);
  const notFound = notFoundNow ?? (txQuery.isPending ? lastNotFound : null);

  let body;
  if (txQuery.isPending && !notFound) {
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
        {live && <TxLiveStatus view={live} />}
        <TransactionDetail tx={tx} />
      </>
    );
  } else if (notFound) {
    // The server says whether its node was asked. An older server says nothing of the node.
    const node = notFoundNode(notFound);
    const description = node === 'not-known'
      ? 'It is in no block the explorer holds, and our node does not have it waiting. It may not have reached our node yet, or a block the explorer has not read yet may hold it: this page keeps looking.'
      : node === 'unavailable'
        ? 'It is in no block the explorer holds. Our node cannot be asked right now, so it may still be waiting for a block: this page keeps looking.'
        : "This transaction is not in the explorer's index. It may not be synced yet.";
    body = (
      <StatePanel
        title="Transaction not found"
        description={description}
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
      <TransactionHeading txid={txid} tx={tx} live={live} />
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
