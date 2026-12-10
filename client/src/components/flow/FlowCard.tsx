import { Link } from 'react-router-dom';
import { HiOutlineArrowRight } from 'react-icons/hi2';
import type { TxView } from '../../types/api';
import { formatCoin, formatNumber, truncateHash } from '../../utils/formatters';
import { addressPath, txPath } from '../../utils/routes';
import {
  NET_TOLERANCE,
  buildInputEntries,
  buildOutputEntries,
  classifyTransaction,
  type FlowEntry,
} from './flowModel';
import './flow.css';

/** Inputs and outputs listed before a "+N more" line. */
const PREVIEW_LIMIT = 4;

function FlowNode({ entry }: { entry: FlowEntry }) {
  const href = typeof entry.href === 'string' ? entry.href : entry.address ? addressPath(entry.address) : null;

  return (
    <div className={`searchv2-flow-node ${entry.isFocus ? 'focus' : ''}`}>
      <span className="searchv2-flow-node-amount">{formatCoin(entry.amount)} DFCN</span>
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
      {entry.isFocus && <span className="searchv2-flow-node-tag">matched address</span>}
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
  const direction = classifyTransaction(tx, focusAddress);
  const txTotalIn =
    typeof tx.totalValueIn === 'number'
      ? tx.totalValueIn
      : inputs.reduce((sum, input) => sum + input.amount, 0);
  const txTotalOut =
    typeof tx.totalValueOut === 'number'
      ? tx.totalValueOut
      : outputs.reduce((sum, output) => sum + output.amount, 0);
  const txFee = typeof tx.fee === 'number' ? tx.fee : Math.max(txTotalIn - txTotalOut, 0);
  const netSign = direction.net > NET_TOLERANCE ? '+' : direction.net < -NET_TOLERANCE ? '-' : '';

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
          Value transacted: <strong>{formatCoin(txTotalOut)} DFCN</strong>
        </span>
        <span className="searchv2-flow-metric">
          Total in: <strong>{formatCoin(txTotalIn)} DFCN</strong>
        </span>
        <span className="searchv2-flow-metric">
          Fee: <strong>{formatCoin(txFee)} DFCN</strong>
        </span>
        <span className="searchv2-flow-metric">
          Confirmations: <strong>{formatNumber(tx.confirmations)}</strong>
        </span>
        {focusAddress && (
          <span
            className={`searchv2-flow-metric searchv2-flow-net ${
              direction.net > NET_TOLERANCE ? 'positive' : direction.net < -NET_TOLERANCE ? 'negative' : 'flat'
            }`}
          >
            Net on this address: <strong>{netSign}{formatCoin(Math.abs(direction.net))} DFCN</strong>
          </span>
        )}
      </div>
    </article>
  );
}
