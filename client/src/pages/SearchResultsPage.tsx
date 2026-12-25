import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { isAddress } from '@defcon/shared';
import { HiOutlineMagnifyingGlass } from 'react-icons/hi2';
import { fetchSearch } from '../services/api';
import StatePanel from '../components/ui/StatePanel';
import {
  errorStatus,
  getErrorMessage,
  isNotFoundError,
  retryFailedRequestOnce,
} from '../components/flow/flowModel';
import { addressPath, blockPath, txPath } from '../utils/routes';
import './PageStyles.css';
import '../components/flow/flow.css';

/** The form of a transaction ID (and of a block hash). */
const HEX64 = /^[0-9a-fA-F]{64}$/;

/** The highest block height the search API looks up (server/src/routes/search.routes.ts). */
const MAX_SEARCH_HEIGHT = 100_000_000;

/**
 * The page a query names without asking the search: a block height (digits only) or a
 * well-formed address. Those pages ask the API themselves and say "not found" on their own.
 * A 64-character hex value may be a block hash or a txid, so only a search answer can tell.
 */
function directPath(query: string): string | null {
  if (/^\d+$/.test(query)) {
    const height = Number(query);
    return height <= MAX_SEARCH_HEIGHT ? blockPath(height) : null;
  }
  return isAddress(query) ? addressPath(query) : null;
}

/**
 * Resolves one query and replaces this history entry with the object's own page, so Back
 * returns to where the search started instead of bouncing through this page again. Only a
 * certain answer picks the page: when the search fails, the query stays here with a retry.
 */
function SearchResolver({ query }: { query: string }) {
  const navigate = useNavigate();
  // The answer area keeps the focus when "Try again" (which it replaces while the search runs) is
  // used, so a keyboard or screen reader user is not dropped to the top of the page.
  const answerRef = useRef<HTMLDivElement>(null);
  const answer = (panel: ReactNode) => (
    <div ref={answerRef} className="searchv2-answer" tabIndex={-1} aria-live="polite">
      {panel}
    </div>
  );
  const direct = directPath(query);
  const searchQuery = useQuery({
    queryKey: ['search', query],
    queryFn: () => fetchSearch(query),
    retry: retryFailedRequestOnce,
    enabled: direct === null,
  });
  const result = searchQuery.isPlaceholderData ? undefined : searchQuery.data;

  let target: string | null = direct;
  if (result?.type === 'block') target = blockPath(result.result.height);
  else if (result?.type === 'transaction') target = txPath(result.result.txid);
  else if (result?.type === 'address') target = addressPath(result.result.address);

  useEffect(() => {
    if (target) navigate(target, { replace: true });
  }, [navigate, target]);

  if (target || searchQuery.isPending) {
    return answer(<StatePanel title="Searching..." description={`Looking for "${query}" in blocks, transactions and addresses.`} />);
  }

  if (isNotFoundError(searchQuery.error)) {
    // A transaction that was just sent may not have reached the explorer's node yet. Its page follows it.
    const mayBeNewTx = HEX64.test(query);
    return answer(
      <StatePanel
        title="No results found"
        description={mayBeNewTx
          ? `No block, transaction or address matches "${query}". If it is a transaction that was just sent, its page shows it as soon as our node has it.`
          : `No block, transaction or address matches "${query}".`}
        action={
          <div className="searchv2-state-actions">
            {mayBeNewTx && <Link to={txPath(query.toLowerCase())} className="btn btn-primary">Follow this transaction</Link>}
            <Link to="/blocks" className="btn btn-secondary">Latest Blocks</Link>
            <Link to="/richlist" className="btn btn-secondary">Rich List</Link>
          </div>
        }
      />
    );
  }

  if (errorStatus(searchQuery.error) === 400) {
    return answer(
      <StatePanel
        title="That search is not valid"
        description={getErrorMessage(searchQuery.error, 'The search query was rejected.')}
      />
    );
  }

  return answer(
    <StatePanel
      tone="danger"
      title="Search is not available right now"
      description={getErrorMessage(searchQuery.error, 'The search request failed.')}
      action={
        // While it runs, the query has no answer yet, so the page shows "Searching..." again.
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => {
            answerRef.current?.focus({ preventScroll: true });
            void searchQuery.refetch();
          }}
        >
          Try again
        </button>
      }
    />
  );
}

export default function SearchResultsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const query = (searchParams.get('q') || '').trim();
  const [draftQuery, setDraftQuery] = useState(query);

  useEffect(() => {
    setDraftQuery(query);
  }, [query]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = draftQuery.trim();
    setSearchParams(normalized ? { q: normalized } : {});
  };

  return (
    <div className="fade-in searchv2-page">
      <div className="page-header">
        <h1 className="page-title">
          <HiOutlineMagnifyingGlass /> Search
        </h1>
      </div>

      <div className="card searchv2-query-card">
        <form role="search" onSubmit={handleSubmit} className="searchv2-query-form">
          <div className="search-container searchv2-query-input">
            <HiOutlineMagnifyingGlass className="search-icon" />
            <input
              type="search"
              className="search-input"
              aria-label="Search the chain"
              placeholder="Block height or hash, transaction ID, or address"
              value={draftQuery}
              onChange={(event) => setDraftQuery(event.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-primary">Search</button>
        </form>
      </div>

      {query ? (
        <SearchResolver key={query} query={query} />
      ) : (
        <StatePanel title="Enter a search query" description="Search by block height, block hash, transaction ID or address." />
      )}
    </div>
  );
}
