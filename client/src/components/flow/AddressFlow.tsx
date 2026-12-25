import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  HiOutlineArrowDownTray,
  HiOutlineArrowUpTray,
  HiOutlineArrowsRightLeft,
  HiOutlineDocumentText,
  HiOutlineWallet,
} from 'react-icons/hi2';
import { addressTxsCsvUrl, fetchAddress, fetchAddressTxs } from '../../services/api';
import type { TxView } from '../../types/api';
import { formatCoin, formatNumber } from '../../utils/formatters';
import { usePagedQuery } from '../../hooks/usePagedQuery';
import Pager from '../ui/Pager';
import RefreshFailedNote from '../ui/RefreshFailedNote';
import StatePanel from '../ui/StatePanel';
import AddressTxFilters from './AddressTxFilters';
import AddressTxRow from './AddressTxRow';
import { endsBeforeItStarts, isFiltered, readTxFilter, writeTxFilter } from './addressTxFilter';
import { getErrorMessage, isNotFoundError, retryFailedRequestOnce } from './flowModel';
import './flow.css';

// One line per transaction, so a page holds more than the old full-size cards did.
const ADDRESS_TX_PAGE_SIZE = 20;

/**
 * The address page body. Mount it with `key={address}` so a different address starts on page 1
 * with no data carried over from the previous one. The filter of the list lives in the URL
 * (`?kind=&from=&to=`), so it survives a look at one of the transactions and can be shared.
 */
export default function AddressFlow({ address }: { address: string }) {
  const [params, setParams] = useSearchParams();
  const filter = readTxFilter(params);
  const filtered = isFiltered(filter);
  const impossible = endsBeforeItStarts(filter);
  const summaryQuery = useQuery({
    queryKey: ['address', address],
    queryFn: () => fetchAddress(address),
    retry: retryFailedRequestOnce,
  });
  const summary = summaryQuery.data ?? null;
  // A refresh that fails after a new block keeps what is on screen: the error states are only for
  // a summary or a list that never loaded.
  const summaryNotFound = !summary && isNotFoundError(summaryQuery.error);
  const summaryError =
    !summary && summaryQuery.error != null && !summaryNotFound
      ? getErrorMessage(summaryQuery.error, 'Address details could not be loaded.')
      : null;

  // While another page loads, the rows of the page before stay on screen under their own page number.
  const txList = usePagedQuery({
    queryKey: (page) => ['address-txs', address, filter, page, ADDRESS_TX_PAGE_SIZE],
    queryFn: (page) => fetchAddressTxs(address, page, ADDRESS_TX_PAGE_SIZE, filter),
    pagesOf: (answer) => answer.pagination?.pages,
    enabled: !impossible,
  });
  const txs = (txList.answer?.data || []) as TxView[];
  const txsError = txList.error != null ? getErrorMessage(txList.error, 'Address transactions could not be loaded.') : null;
  const listed = impossible || txList.isLoading || txsError ? null : txList.answer?.pagination?.total ?? txs.length;
  // Of a filtered list only the matching transactions are counted, which says nothing of the others.
  const txTotal = summary?.txCount ?? (filtered ? null : listed);

  // Neither a summary nor a single indexed transaction: the explorer has never seen this address.
  if (summaryNotFound && !filtered && listed != null && txs.length === 0) {
    return (
      <StatePanel
        title="Address not found"
        description="This address has no transactions in the explorer's index yet."
        action={<Link to="/richlist" className="btn btn-secondary">Rich List</Link>}
      />
    );
  }

  return (
    <>
      {summaryQuery.isPending && <StatePanel title="Loading address..." />}

      {summaryError && (
        <StatePanel tone="danger" title="Address details could not be loaded" description={summaryError} />
      )}

      {summary && (
        <div className="grid-stats searchv2-address-stats">
          <article className="stat-card">
            <div className="stat-label">
              <HiOutlineWallet /> Balance
            </div>
            <div className="stat-value">{formatCoin(summary.balance)}</div>
            <div className="stat-change">DFCN</div>
          </article>
          <article className="stat-card">
            <div className="stat-label">
              <HiOutlineArrowDownTray /> Total Received
            </div>
            <div className="stat-value searchv2-positive">{formatCoin(summary.totalReceived)}</div>
            <div className="stat-change">DFCN</div>
          </article>
          <article className="stat-card">
            <div className="stat-label">
              <HiOutlineArrowUpTray /> Total Sent
            </div>
            <div className="stat-value searchv2-negative">{formatCoin(summary.totalSent)}</div>
            <div className="stat-change">DFCN</div>
          </article>
          <article className="stat-card">
            <div className="stat-label">
              <HiOutlineDocumentText /> Transactions
            </div>
            <div className="stat-value">{formatNumber(summary.txCount)}</div>
          </article>
        </div>
      )}

      <div className="card searchv2-address-flows">
        <div className="card-header">
          <h2 className="card-title">
            <HiOutlineArrowsRightLeft /> Transactions
          </h2>
          {listed != null && txTotal != null && (
            <span className="searchv2-address-total">
              {formatNumber(txTotal)} total transaction{txTotal === 1 ? '' : 's'}
            </span>
          )}
        </div>

        {summaryNotFound && (
          <div className="searchv2-inline-state">
            Address summary is not indexed yet. Showing transactions where this address appears.
          </div>
        )}

        <AddressTxFilters
          filter={filter}
          onChange={(next) => setParams(writeTxFilter(params, next), { replace: true })}
          listed={listed}
          csvUrl={addressTxsCsvUrl(address, filter)}
        />

        {txList.staleSince != null && <RefreshFailedNote since={txList.staleSince} />}

        {impossible && <div className="searchv2-inline-state">The period ends before it starts. Choose a first day that is not after the last one.</div>}

        {!impossible && txList.isLoading && <div className="searchv2-inline-state">Loading transactions for this address...</div>}

        {/* A request that failed says nothing about the address: it is not an empty list. */}
        {txsError && (
          <StatePanel
            tone="danger"
            title="Transactions could not be loaded"
            description={txsError}
            action={
              <button type="button" className="btn btn-secondary" onClick={txList.retry}>
                Try again
              </button>
            }
          />
        )}

        {listed != null && txs.length === 0 && (
          <div className="searchv2-inline-state">
            {filtered ? 'No transaction of this address matches the filters.' : 'No transactions found for this address yet.'}
          </div>
        )}

        {listed != null && txs.length > 0 && (
          <ul className="address-tx-rows" aria-busy={txList.loadingPage != null}>
            {txs.map((tx) => (
              <AddressTxRow key={tx.txid} tx={tx} address={address} />
            ))}
          </ul>
        )}

        {!impossible && (
          <Pager page={txList.page} pages={txList.pages} onPage={txList.goTo} label="Address transaction pages" loadingPage={txList.loadingPage} />
        )}
      </div>
    </>
  );
}
