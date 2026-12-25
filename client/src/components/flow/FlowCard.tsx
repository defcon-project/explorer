import { Link } from 'react-router-dom';
import { HiOutlineArrowRight } from 'react-icons/hi2';
import type { TxView } from '../../types/api';
import { formatNumber, truncateHash } from '../../utils/formatters';
import { addressPath, txPath } from '../../utils/routes';
import { formatSatsAmount, formatSatsChange, toSats } from '../../utils/sats';
import OwnLabel from '../ui/OwnLabel';
import {
  buildInputEntries,
  buildOutputEntries,
  classifyTransaction,
  netDirection,
  type FlowEntry,
} from './flowModel';
import './flow.css';

/** Inputs and outputs listed before a "+N more" line. */
const PREVIEW_LIMIT = 4;

function FlowNode({ entry }: { entry: FlowEntry }) {
  const href = typeof entry.href === 'string' ? entry.href : entry.address ? addressPath(entry.address) : null;
  const tags = [entry.isFocus && 'matched address', entry.sharedBy > 0 && `shared by ${entry.sharedBy} addresses`].filter(Boolean);

  return (
    <div className={`searchv2-flow-node ${entry.isFocus ? 'focus' : ''}`}>
      <span className="searchv2-flow-node-amount">{formatSatsAmount(entry.amountSat)}</span>
      {href ? (
        <Link
          to={href}
          className="searchv2-flow-node-address mono"
          title={entry.isFocus ? 'Open transaction details' : 'Open address'}
        >
          {entry.address ? truncateHash(entry.address, 14) : entry.label}
        </Link>
      ) : (
        <span className="searchv2-flow-node-address">{entry.label}</span>
      )}
      {/* The page's own address has its label at the top. */}
      {!entry.isFocus && <OwnLabel id={entry.address} />}
      {tags.length > 0 && <span className="searchv2-flow-node-tag">{tags.join(' · ')}</span>}
    </div>
  );
}

interface FlowCardProps {
  tx: TxView;
  /** The address whose page lists this transaction; its rows are highlighted and its net value shown. */
  focusAddress?: string;
}

/**
 * The flow of one transaction, opened inside a row of an address page (`AddressTxRow`). The row
 * already shows the txid, block and time, so the card has no header of its own.
 */
export default function FlowCard({ tx, focusAddress }: FlowCardProps) {
  const inputs = buildInputEntries(tx, focusAddress);
  const outputs = buildOutputEntries(tx, focusAddress);
  const { netSat } = classifyTransaction(tx, focusAddress);

  const resolveFlowAddressHref = (address: string | null, isFocus: boolean): string | null => {
    if (!address) return null;
    if (isFocus && focusAddress) {
      // Already on this address page; open the transaction instead of a link to the same page.
      return txPath(tx.txid);
    }
    return addressPath(address);
  };

  return (
    <article className="card searchv2-flow-card embedded">
      <div className="searchv2-flow-grid">
        <div className="searchv2-flow-column">
          <p className="searchv2-flow-column-title">
            {formatNumber(inputs.length)} input{inputs.length === 1 ? '' : 's'} consumed
          </p>
          <div className="searchv2-flow-list">
            {inputs.slice(0, PREVIEW_LIMIT).map((entry) => (
              <FlowNode
                key={entry.key}
                entry={{
                  ...entry,
                  href: resolveFlowAddressHref(entry.address, entry.isFocus),
                }}
              />
            ))}
          </div>
          {inputs.length > PREVIEW_LIMIT && (
            <p className="searchv2-flow-more">+{formatNumber(inputs.length - PREVIEW_LIMIT)} more inputs</p>
          )}
        </div>

        <div className="searchv2-flow-middle" aria-hidden="true">
          <span className="searchv2-flow-dot" />
          <span className="searchv2-flow-dot" />
          <span className="searchv2-flow-dot" />
          <HiOutlineArrowRight className="searchv2-flow-arrow" />
        </div>

        <div className="searchv2-flow-column">
          <p className="searchv2-flow-column-title">
            {formatNumber(outputs.length)} output{outputs.length === 1 ? '' : 's'} created
          </p>
          <div className="searchv2-flow-list">
            {outputs.slice(0, PREVIEW_LIMIT).map((entry) => (
              <FlowNode
                key={entry.key}
                entry={{
                  ...entry,
                  href: resolveFlowAddressHref(entry.address, entry.isFocus),
                }}
              />
            ))}
          </div>
          {outputs.length > PREVIEW_LIMIT && (
            <p className="searchv2-flow-more">
              +{formatNumber(outputs.length - PREVIEW_LIMIT)} more outputs
            </p>
          )}
        </div>
      </div>

      <div className="searchv2-flow-footer">
        <span className="searchv2-flow-metric">
          Value transacted: <strong>{formatSatsAmount(toSats(tx.totalValueOutSat, tx.totalValueOut))}</strong>
        </span>
        <span className="searchv2-flow-metric">
          Total in: <strong>{formatSatsAmount(toSats(tx.totalValueInSat, tx.totalValueIn))}</strong>
        </span>
        <span className="searchv2-flow-metric">
          Fee: <strong>{formatSatsAmount(toSats(tx.feeSat, tx.fee))}</strong>
        </span>
        <span className="searchv2-flow-metric">
          Confirmations: <strong>{formatNumber(tx.confirmations)}</strong>
        </span>
        {focusAddress && (
          <span className={`searchv2-flow-metric searchv2-flow-net ${netDirection(netSat)}`}>
            Net on this address: <strong>{formatSatsChange(netSat)}</strong>
          </span>
        )}
      </div>
    </article>
  );
}
