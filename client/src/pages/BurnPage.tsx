import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { HiOutlineFire } from 'react-icons/hi2';
import { BURN, type BurnContract, type PendingBurnContract } from '@defcon/shared';
import { fetchBurnPage } from '../services/validatedApi';
import ChainLockBadge from '../components/ui/ChainLockBadge';
import CopyButton from '../components/ui/CopyButton';
import Pager from '../components/ui/Pager';
import RefreshFailedNote from '../components/ui/RefreshFailedNote';
import StatePanel from '../components/ui/StatePanel';
import TimeText from '../components/ui/TimeText';
import { usePagedQuery } from '../hooks/usePagedQuery';
import { formatNumber, truncateHash } from '../utils/formatters';
import { addressPath, blockPath, txPath } from '../utils/routes';
import { formatSatsAmount } from '../utils/sats';
import './PageStyles.css';
import './BurnPage.css';

const PAGE_SIZE = 20;
const COMMAND = `decodescript ${BURN.SCRIPT}`;

/** Paid to the burn address, burned in an output of the script itself, or both in one transaction. */
function wayOf({ toAddressSat, directSat }: PendingBurnContract): string {
  if (directSat === '0') return 'To the burn address';
  return toAddressSat === '0' ? 'Burn script' : 'Both ways';
}

function BurnRow({ burn, time, block }: { burn: PendingBurnContract; time: ReactNode; block: ReactNode }) {
  return (
    <tr>
      <td data-label="Time">{time}</td>
      <td data-label="Amount" className="burn-amount">{formatSatsAmount(BigInt(burn.amountSat))}</td>
      <td data-label="How">{wayOf(burn)}</td>
      <td data-label="Block">{block}</td>
      <td data-label="Transaction"><Link to={txPath(burn.txid)} className="mono" title={burn.txid}>{truncateHash(burn.txid, 8)}</Link></td>
    </tr>
  );
}

function Burns({ burns, pending }: { burns: BurnContract[]; pending: PendingBurnContract[] }) {
  return (
    <div className="burn-table-wrap">
      <table className="burn-table">
        <thead>
          <tr><th>Time</th><th>Amount</th><th>How</th><th>Block</th><th>Transaction</th></tr>
        </thead>
        <tbody>
          {pending.map((burn) => (
            <BurnRow key={burn.txid} burn={burn} time={<span className="badge warning">Pending</span>} block="Waits for a block" />
          ))}
          {burns.map((burn) => (
            <BurnRow
              key={burn.txid}
              burn={burn}
              time={<TimeText value={burn.time * 1000} />}
              block={<span className="burn-block"><Link to={blockPath(burn.height)}>#{formatNumber(burn.height)}</Link> <ChainLockBadge locked={burn.chainLocked} compact /></span>}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** What was burned, how anybody can check that it is gone, and every burn. */
export default function BurnPage() {
  const list = usePagedQuery({
    queryKey: (page) => ['burn', page],
    queryFn: (page) => fetchBurnPage(page, PAGE_SIZE),
    pagesOf: (answer) => answer.pagination.pages,
  });
  const data = list.answer?.data;
  const pending = data?.pending ?? [];
  // What waits is newer than every block, so it stands on the first page only.
  const listed = list.page === 1 ? pending : [];
  const pendingSat = pending.reduce((sum, { amountSat }) => sum + BigInt(amountSat), 0n);
  const figure = (value: () => string) => (data ? value() : list.isLoading ? '…' : 'N/A');

  return (
    <div className="fade-in burn-page">
      <div className="page-header">
        <h1 className="page-title"><HiOutlineFire aria-hidden="true" /> Burned DFCN</h1>
        <p className="page-subtitle">Coins that were taken out of circulation for good.</p>
      </div>

      <div className="grid-stats burn-figures">
        <div className="stat-card">
          <div className="stat-label">Burned</div>
          <div className="stat-value">{figure(() => formatSatsAmount(BigInt(data!.total.amountSat)))}</div>
          <div className="stat-change">already left out of the circulating supply</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Burns</div>
          <div className="stat-value">{figure(() => formatNumber(data!.total.count))}</div>
          <div className="stat-change">transactions in blocks</div>
        </div>
        <div className="stat-card">
          <div className="stat-label">Pending</div>
          <div className="stat-value">{figure(() => (data!.pending ? formatSatsAmount(pendingSat) : 'N/A'))}</div>
          <div className="stat-change">waits for a block, not counted yet</div>
        </div>
      </div>

      <section className="card burn-verify" aria-labelledby="burn-verify-title">
        <h2 className="card-title" id="burn-verify-title">The burn address</h2>
        <p className="burn-address">
          <Link to={addressPath(BURN.ADDRESS)} className="mono">{BURN.ADDRESS}</Link>
          <CopyButton value={BURN.ADDRESS} label="burn address" />
        </p>
        <p>
          This address is the hash of a script that always fails. It was not made from a private key, so there is no key to
          keep or lose.
        </p>
        <p className="burn-warning"><strong>Whatever is sent to it is gone for good.</strong> Nobody can send it back.</p>
        <h3>Don&apos;t trust us. Verify the burn.</h3>
        <ol>
          <li>
            Open the console of your own DeFCoN wallet and run:
            <span className="burn-command"><code>{COMMAND}</code><CopyButton value={COMMAND} label="command" /></span>
          </li>
          <li>The answer shows the script. It begins with <code>OP_RETURN</code>, and such a script fails no matter what anybody brings to spend it.</li>
          <li>Its <code>p2sh</code> field is the address of that script. It has to be the burn address above.</li>
        </ol>
        <p className="text-muted">An output that holds the script itself, with an amount on it, burns that amount too, and is counted here.</p>
      </section>

      <section className="card" aria-labelledby="burn-list-title">
        <h2 className="card-title" id="burn-list-title">Every burn</h2>
        {list.staleSince != null && <RefreshFailedNote since={list.staleSince} />}
        {list.isLoading ? (
          <StatePanel title="Loading burns..." />
        ) : !data ? (
          <StatePanel
            tone="danger"
            title="The burns could not be loaded"
            description="This says nothing about how much was burned."
            action={<button type="button" className="btn btn-secondary" onClick={list.retry}>Try again</button>}
          />
        ) : (
          <>
            {data.pending === null && <p className="text-muted">The node could not be asked what waits for a block.</p>}
            {data.total.count + data.burns.length + pending.length === 0 ? (
              <StatePanel title="Nothing has been burned yet" />
            ) : data.burns.length + listed.length === 0 ? (
              // Replaced blocks took burns with them, and the list no longer reaches this far.
              <StatePanel
                title="No burns on this page"
                action={list.page > 1 && <button type="button" className="btn btn-secondary" onClick={() => list.goTo(1)}>Back to the first page</button>}
              />
            ) : (
              <Burns burns={data.burns} pending={listed} />
            )}
            <Pager page={list.page} pages={list.pages} onPage={list.goTo} label="Burn pages" loadingPage={list.loadingPage} />
          </>
        )}
      </section>
    </div>
  );
}
