import { HiOutlineClock, HiOutlineLockClosed } from 'react-icons/hi2';
import './ChainLockBadge.css';

const LOCKED_TITLE = 'A ChainLock covers this block: it is final and will not be replaced.';
const AWAITING_TITLE = 'No ChainLock covers this block yet. Until one does, another block could replace it.';

interface ChainLockBadgeProps {
  /** The API's `chainLocked`: true, false, or absent when the server could not say. */
  locked: unknown;
  /** For a row of a short list: a small mark with the words left to screen readers and the tooltip. */
  compact?: boolean;
}

/**
 * "ChainLocked" or "Awaiting ChainLock" for a block, or for a transaction by its block. Without an
 * answer from the server it shows nothing: a missing answer is not "not locked".
 */
export default function ChainLockBadge({ locked, compact = false }: ChainLockBadgeProps) {
  if (locked !== true && locked !== false) return null;
  const label = locked ? 'ChainLocked' : 'Awaiting ChainLock';
  const Icon = locked ? HiOutlineLockClosed : HiOutlineClock;
  const title = locked ? LOCKED_TITLE : AWAITING_TITLE;

  if (compact) {
    return (
      <span className={`chainlock-mark ${locked ? 'locked' : 'awaiting'}`} title={title}>
        <Icon aria-hidden="true" />
        <span className="sr-only">{label}</span>
      </span>
    );
  }
  return (
    <span className={`badge chainlock-badge ${locked ? 'success' : 'warning'}`} title={title}>
      <Icon aria-hidden="true" />
      {label}
    </span>
  );
}
