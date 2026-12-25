import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { HiOutlineChevronDown } from 'react-icons/hi2';
import type { TxView } from '../../types/api';
import { formatNumber, truncateHash } from '../../utils/formatters';
import { blockPath, txPath } from '../../utils/routes';
import { formatSatsChange } from '../../utils/sats';
import TimeText from '../ui/TimeText';
import FlowCard from './FlowCard';
import { classifyTransaction, masternodeTxName, netDirection } from './flowModel';
import './flow.css';

/** One transaction on an address page: a single line with what it did to the address, opening its full flow below. */
export default function AddressTxRow({ tx, address }: { tx: TxView; address: string }) {
  const [open, setOpen] = useState(false);
  const flowId = useId();
  const kind = classifyTransaction(tx, address);
  const shortTxid = truncateHash(tx.txid, 8);
  const isNamed = kind.label === masternodeTxName(tx.txType);

  return (
    <li className={`address-tx-row${open ? ' open' : ''}`}>
      <div className={`address-tx-row-line${isNamed ? ' named' : ''}`}>
        <span className="address-tx-row-kind">
          <span className={`badge ${kind.tone !== 'neutral' ? kind.tone : ''}`}>{kind.label}</span>
          {tx.isDonation && <span className="badge donate">Donate</span>}
        </span>
        <Link to={txPath(tx.txid)} className="hash mono address-tx-row-txid" title={tx.txid}>
          {shortTxid}
        </Link>
        <Link to={blockPath(tx.blockheight)} className="hash address-tx-row-block">
          #{formatNumber(tx.blockheight)}
        </Link>
        <span className="address-tx-row-time">
          <TimeText value={tx.blocktime * 1000} />
        </span>
        <span className={`address-tx-row-amount ${netDirection(kind.netSat)}`}>{formatSatsChange(kind.netSat)}</span>
        <button
          type="button"
          className="address-tx-row-toggle"
          aria-expanded={open}
          aria-controls={flowId}
          aria-label={`${open ? 'Hide' : 'Show'} the flow of transaction ${shortTxid}`}
          onClick={() => setOpen((current) => !current)}
        >
          <HiOutlineChevronDown aria-hidden="true" />
        </button>
        {kind.sharedBy > 0 && (
          <span
            className="badge address-tx-row-shared"
            title={`Paid to ${kind.sharedBy} addresses together. The page of each of them shows the whole amount.`}
          >
            Shared output
          </span>
        )}
      </div>
      <div id={flowId} className="address-tx-row-flow" hidden={!open}>
        {open && <FlowCard tx={tx} focusAddress={address} />}
      </div>
    </li>
  );
}
