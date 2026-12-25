import { useEffect, useState } from 'react';
import { usePageVisibility } from './usePageVisibility';

/** The current time in milliseconds, renewed every `intervalMs` while the page is visible. */
export function useNow(intervalMs: number): number {
  const isPageVisible = usePageVisibility();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isPageVisible) return;
    // Back on the page after a while, the old time would show for a whole interval.
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs, isPageVisible]);

  return nowMs;
}
