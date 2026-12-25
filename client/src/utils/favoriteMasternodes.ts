import { useSyncExternalStore } from 'react';
import { createBrowserStore } from './browserStore';

/** The visitor's starred masternodes ("My nodes"): a list of proTxHashes kept in this browser. */
export const FAVORITES_KEY = 'deftrack-fav-masternodes';
export const MAX_FAVORITES = 50;

const PRO_TX = /^[0-9a-f]{64}$/;

/** Lower-case proTxHashes, without duplicates, at most MAX_FAVORITES; anything else is dropped. */
function clean(value: unknown): string[] {
  const list: string[] = [];
  if (!Array.isArray(value)) return list;
  for (const item of value) {
    const id = typeof item === 'string' ? item.toLowerCase() : '';
    if (PRO_TX.test(id) && !list.includes(id)) list.push(id);
    if (list.length === MAX_FAVORITES) break;
  }
  return list;
}

const store = createBrowserStore<readonly string[]>(FAVORITES_KEY, clean);

export type FavoriteToggle = 'added' | 'removed' | 'full' | 'invalid';

/** Stars or unstars a proTxHash. A full list (MAX_FAVORITES) refuses a new star rather than dropping one. */
export function toggleFavorite(proTxHash: string): FavoriteToggle {
  const id = proTxHash.toLowerCase();
  if (!PRO_TX.test(id)) return 'invalid';
  const { value: list } = store.current();
  let next: string[];
  let result: FavoriteToggle;
  if (list.includes(id)) {
    next = list.filter((item) => item !== id);
    result = 'removed';
  } else if (list.length >= MAX_FAVORITES) {
    return 'full';
  } else {
    next = [...list, id];
    result = 'added';
  }
  store.save(next);
  return result;
}

export function useFavoriteMasternodes() {
  const { value: list, persistent } = useSyncExternalStore(store.subscribe, store.current, store.current);
  return {
    favorites: list,
    persistent,
    isFavorite: (proTxHash: string | null | undefined) => Boolean(proTxHash) && list.includes(proTxHash!.toLowerCase()),
    toggle: toggleFavorite,
  };
}
