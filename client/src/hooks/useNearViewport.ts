import { useEffect, useState } from 'react';

/**
 * Tells when an element has come near the visible part of the page, and keeps saying so afterwards.
 * Returns a ref to put on the element and the answer.
 *
 * Watching starts only while `watching` is true: a page that is still short because its data has
 * not arrived has everything "near", and that answer would stick. `margin` is how far below (or
 * above) the window, in pixels, still counts as near. A browser that cannot watch for this says
 * "near" from the start.
 */
export function useNearViewport<T extends Element>(
  watching: boolean,
  margin = 200,
): [(element: T | null) => void, boolean] {
  const [element, setElement] = useState<T | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    if (near || !watching || !element) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: `${margin}px 0px` },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, near, watching, margin]);

  return [setElement, near];
}
