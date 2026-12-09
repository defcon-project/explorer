import { formatNumber } from '../../utils/formatters';
import './tableControls.css';

interface CursorPagerProps {
  /** Names the navigation landmark, for example "Block pages". */
  label: string;
  /** The page the rows on screen belong to. */
  page: number;
  /** The page that is loading while those rows stand in for it, otherwise `null`. */
  loadingPage: number | null;
  canGoBack: boolean;
  canGoNext: boolean;
  onBack: () => void;
  onNext: () => void;
}

/**
 * Previous / next buttons with "Page N", for a list whose number of pages is not known.
 *
 * While a page loads both buttons are inactive, but stay focusable (`aria-disabled`): a disabled
 * button would drop the keyboard focus on every page turn.
 */
export default function CursorPager({ label, page, loadingPage, canGoBack, canGoNext, onBack, onNext }: CursorPagerProps) {
  const turning = loadingPage != null;
  return (
    <>
      <nav className="pagination" aria-label={label}>
        <button
          type="button"
          onClick={onBack}
          disabled={!turning && !canGoBack}
          aria-disabled={turning || undefined}
          aria-label="Previous page"
        >
          &lsaquo;
        </button>
        <span className="pager-label">Page {formatNumber(page)}</span>
        <button
          type="button"
          onClick={onNext}
          disabled={!turning && !canGoNext}
          aria-disabled={turning || undefined}
          aria-label="Next page"
        >
          &rsaquo;
        </button>
      </nav>
      {/* Always present, so the announcement is heard and the page below does not jump. */}
      <p className="pager-status" role="status">
        {turning ? `Loading page ${formatNumber(loadingPage)}...` : ''}
      </p>
    </>
  );
}
