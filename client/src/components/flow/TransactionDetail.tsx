import { Link } from 'react-router-dom';
import { HiOutlineArrowLeft, HiOutlineArrowRight, HiOutlineChevronRight } from 'react-icons/hi2';
import type { ChainRecord } from '../../hooks/useChainRecord';
import type { TxView } from '../../types/api';
import { formatBytes, formatNumber, truncateHash } from '../../utils/formatters';
import { addressPath, blockPath, txPath } from '../../utils/routes';
import OwnLabel from '../ui/OwnLabel';
import TimeText from '../ui/TimeText';
import { formatSats, formatSatsAmount, toSats } from '../../utils/sats';
import SpecialTxDetail from './SpecialTxDetail';
import { specialTxView } from './specialTxModel';
import { buildTxIoTable, type TxIoRow } from './txDetailModel';
import { waitingBlockFact } from './txLiveModel';
import './txDetail.css';

/** Every address is shortened the same way, so one address reads the same in every row. */
const ADDRESS_CHARS = 10;

function entryName(row: TxIoRow): string {
  return `${row.side === 'input' ? 'Input' : 'Output'} #${row.index}`;
}

function IoRow({ row }: { row: TxIoRow }) {
  const Arrow = row.side === 'input' ? HiOutlineArrowRight : HiOutlineArrowLeft;
  return (
    <tr className={`tx-io-row ${row.side}`}>
      <th scope="row" className="tx-io-entry">
        <Arrow aria-hidden="true" className="tx-io-arrow" />
        <span>{entryName(row)}</span>
      </th>
      <td className="tx-io-target">
        {row.addresses.length > 0 ? (
          <ul className="tx-io-addresses">
            {/* A multisig output can name one address twice: the position keeps the keys apart. */}
            {row.addresses.map((address, index) => (
              <li key={`${index}-${address}`}>
                <Link to={addressPath(address)} className="hash mono" title={address}>
                  {truncateHash(address, ADDRESS_CHARS)}
                </Link>
                <OwnLabel id={address} />
              </li>
            ))}
          </ul>
        ) : (
          <span className="tx-io-purpose">{row.purpose}</span>
        )}
      </td>
      <td className="tx-io-amount">
        {row.amountSat == null ? 'N/A' : formatSats(row.amountSat)}
        {/* The column heading names the unit; where the heading is hidden (phones) the cell does. */}
        {row.amountSat != null && <span className="tx-io-unit"> DFCN</span>}
      </td>
    </tr>
  );
}

function IoTable({ tx, explained }: { tx: TxView; explained: boolean }) {
  const table = buildTxIoTable(tx);
  if (table.state === 'protocol') {
    return (
      <p className="tx-io-note">
        {!explained && 'This is a special transaction that the chain itself carries, such as a quorum commitment. '}
        It moves no coins, so it has no inputs or outputs.
      </p>
    );
  }
  if (table.state === 'missing') {
    return <p className="tx-io-note">The inputs and outputs of this transaction are not available right now.</p>;
  }
  return (
    <div className="tx-io-frame">
      <table className="tx-io-table">
        <caption className="sr-only">Inputs, then outputs, in the transaction's own order</caption>
        <thead>
          <tr>
            <th scope="col">Entry</th>
            <th scope="col">Address or purpose</th>
            <th scope="col" className="tx-io-amount">Amount (DFCN)</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row) => <IoRow key={row.key} row={row} />)}
        </tbody>
      </table>
    </div>
  );
}

function TechnicalDetails({ tx }: { tx: TxView }) {
  const table = buildTxIoTable(tx);
  const rows = table.state === 'rows' ? table.rows : [];
  const outputs = rows.filter((row) => row.side === 'output');
  const spentInputs = rows.filter((row) => row.side === 'input' && row.spends);
  const donation = tx.isDonation && typeof tx.donationAmount === 'number' && tx.donationAmount > 0
    ? toSats(undefined, tx.donationAmount)
    : null;

  return (
    <details className="tx-technical">
      <summary>
        <HiOutlineChevronRight aria-hidden="true" className="tx-technical-chevron" />
        <h2 className="tx-technical-title">Technical details</h2>
      </summary>
      <dl className="tx-technical-list">
        <div>
          <dt>Size</dt>
          <dd>{typeof tx.size === 'number' ? formatBytes(tx.size) : 'N/A'}</dd>
        </div>
        <div>
          <dt>Total input</dt>
          <dd className="tx-technical-amount">{formatSatsAmount(toSats(tx.totalValueInSat, tx.totalValueIn))}</dd>
        </div>
        <div>
          <dt>Total output</dt>
          <dd className="tx-technical-amount">{formatSatsAmount(toSats(tx.totalValueOutSat, tx.totalValueOut))}</dd>
        </div>
        {donation != null && (
          <div>
            <dt>Donation</dt>
            <dd className="tx-technical-amount">{formatSatsAmount(donation)}</dd>
          </div>
        )}
      </dl>
      {outputs.length > 0 && (
        <>
          <h3 className="tx-technical-heading">Output script types</h3>
          <ul className="tx-technical-items">
            {outputs.map((row) => (
              <li key={row.key}>
                <span>{entryName(row)}</span> <span className="mono">{row.scriptType ?? 'unknown'}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {spentInputs.length > 0 && (
        <>
          <h3 className="tx-technical-heading">Spent outputs</h3>
          <ul className="tx-technical-items">
            {spentInputs.map((row) => (
              <li key={row.key}>
                <span>{entryName(row)}</span> spends output #{row.spends!.vout} of{' '}
                <Link to={txPath(row.spends!.txid)} className="hash mono" title={row.spends!.txid}>
                  {truncateHash(row.spends!.txid, 10)}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}

/** The transaction page below its heading: block, time and fee, what a special transaction does, every input and output, and the technical details. */
export default function TransactionDetail({ tx }: { tx: ChainRecord<TxView> }) {
  const hasHeight = typeof tx.blockheight === 'number' && Number.isFinite(tx.blockheight);
  const hasTime = typeof tx.blocktime === 'number' && tx.blocktime > 0;
  const special = specialTxView(tx.special, formatNumber);
  return (
    <>
      <dl className="tx-facts">
        <div className="tx-fact">
          <dt>{tx.replaced ? 'Replaced block' : 'Block'}</dt>
          <dd>
            {tx.pending ? waitingBlockFact(tx, formatNumber) : !hasHeight ? 'N/A' : tx.replaced ? (
              // Another block has this height now, so the number is not a link.
              `#${formatNumber(tx.blockheight)}`
            ) : (
              <Link to={blockPath(tx.blockheight)} className="hash">#{formatNumber(tx.blockheight)}</Link>
            )}
          </dd>
        </div>
        <div className="tx-fact">
          <dt>Block time (UTC)</dt>
          <dd>{hasTime ? <TimeText value={tx.blocktime * 1000} /> : 'N/A'}</dd>
        </div>
        <div className="tx-fact">
          <dt>Network fee</dt>
          <dd className="tx-fact-amount">{formatSatsAmount(toSats(tx.feeSat, tx.fee))}</dd>
        </div>
      </dl>

      {special && <SpecialTxDetail view={special} />}

      <section className="tx-io" aria-labelledby="tx-io-title">
        <h2 id="tx-io-title" className="tx-section-title">Inputs &amp; outputs</h2>
        <IoTable tx={tx} explained={special != null} />
      </section>

      <TechnicalDetails tx={tx} />
    </>
  );
}
