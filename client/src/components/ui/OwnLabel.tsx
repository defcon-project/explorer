import { useOwnLabels } from '../../utils/ownLabels';
import './OwnLabel.css';

/** The visitor's own name for an address or a masternode, beside its identifier; nothing without one. */
export default function OwnLabel({ id }: { id: string | null | undefined }) {
  const label = useOwnLabels().labelOf(id);
  if (!label) return null;
  // The space, unlike a margin, is gone where the name goes to a line of its own.
  return <>{' '}<span className="own-label" dir="auto" title={`Your label: ${label}. It is kept only in this browser.`}>{label}</span></>;
}
