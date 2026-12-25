import { Link, useParams } from 'react-router-dom';
import { BURN } from '@defcon/shared';
import { HiOutlineWallet } from 'react-icons/hi2';
import AddressFlow from '../components/flow/AddressFlow';
import CopyButton from '../components/ui/CopyButton';
import OwnLabelEditor from '../components/ui/OwnLabelEditor';
import './PageStyles.css';
import '../components/flow/flow.css';

export default function AddressPage() {
  const address = useParams().address ?? '';

  return (
    <div className="fade-in searchv2-page">
      <div className="page-header">
        <p className="page-kicker">
          <HiOutlineWallet aria-hidden="true" /> Address
        </p>
        {/* The address itself is the title, in full: it wraps rather than being cut off. */}
        <div className="page-title-row">
          <h1 className="page-title page-title-id mono">{address}</h1>
          {/* Keyed, so a "Copied" note for one address never shows beside the next one. */}
          <CopyButton key={address} value={address} label="address" />
        </div>
        {address === BURN.ADDRESS && (
          <p className="address-burn-note">
            <span className="badge warning">Burn address</span> Coins sent here are gone for good: no key can spend them.{' '}
            <Link to="/burn">See what was burned, and how to check it</Link>
          </p>
        )}
        <OwnLabelEditor key={address} id={address} what="address" />
      </div>
      {/* A new address starts on page 1 with nothing carried over from the previous one. */}
      <AddressFlow key={address} address={address} />
    </div>
  );
}
