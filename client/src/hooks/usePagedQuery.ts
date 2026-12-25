import { useState } from 'react';
import { hashKey, useQuery, type QueryKey } from '@tanstack/react-query';

interface PagedQueryOptions<TAnswer> {
  /**
   * The query key of a page. The key of its first page tells one list from another: a changed filter
   * is another list, which starts on its first page with nothing of the one before.
   */
  queryKey: (page: number) => QueryKey;
  queryFn: (page: number) => Promise<TAnswer>;
  /** How many pages the list has, by an answer. An answer that does not say counts as one page. */
  pagesOf: (answer: TAnswer) => number | null | undefined;
  enabled?: boolean;
  staleTime?: number;
  refetchInterval?: number | false;
}

export interface PagedQuery<TAnswer> {
  /** The answer on screen: the asked page's own, or the page before standing in while it loads. */
  answer: TAnswer | undefined;
  /** The page the rows on screen belong to; with no rows, the page that was asked for. */
  page: number;
  /** How many pages the list has, by the latest answer. */
  pages: number;
  /** The page that is loading while another page's rows stand in for it, otherwise `null`. */
  loadingPage: number | null;
  /** Nothing to show yet: the first answer has not arrived. */
  isLoading: boolean;
  /** Why the asked page has nothing to show. A failed refresh of rows on screen is `staleSince`. */
  error: unknown;
  /** When the rows on screen arrived, if a later refresh of them failed; otherwise `null`. */
  staleSince: number | null;
  retry: () => void;
  goTo: (page: number) => void;
}

function pageCount(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : 1;
}

/**
 * Page turns of a list that the server pages by number and whose answers say how many pages there
 * are. The counterpart of `useCursorPages`, with the same four states: the first load, a page turn,
 * a page that failed with nothing to show, and rows on screen whose refresh failed.
 *
 * The rows of the page before stay on screen while a page loads, and until the asked page's own
 * answer arrives the page number is theirs: a step taken meanwhile starts from the page on screen,
 * so pressing "next" twice on a slow answer turns one page.
 */
export function usePagedQuery<TAnswer>({
  queryKey,
  queryFn,
  pagesOf,
  enabled = true,
  staleTime,
  refetchInterval,
}: PagedQueryOptions<TAnswer>): PagedQuery<TAnswer> {
  const list = hashKey(queryKey(1));
  // `asked` is the page the visitor turned to, `settled` the one whose own rows were last on screen.
  const start = { list, asked: 1, settled: 1, pages: 1 };
  const [kept, setKept] = useState(start);
  const state = kept.list === list ? kept : start;

  const query = useQuery({
    queryKey: queryKey(state.asked),
    queryFn: () => queryFn(state.asked),
    // Only the rows last on screen stand in, and only for another page of the same list.
    placeholderData: (previous, previousQuery) =>
      previousQuery && hashKey(previousQuery.queryKey) === hashKey(queryKey(state.settled)) ? previous : undefined,
    enabled,
    // Only what the caller gives: an option set to undefined would replace the client's default.
    ...(staleTime === undefined ? {} : { staleTime }),
    ...(refetchInterval === undefined ? {} : { refetchInterval }),
  });
  const answer = query.data;
  const turning = query.isPlaceholderData;

  // A stand-in answer is the settled page's. A page that failed has no answer of its own; the pager
  // keeps the count it last had.
  const settled = answer !== undefined && !turning ? state.asked : state.settled;
  const pages = answer !== undefined ? pageCount(pagesOf(answer)) : state.pages;
  if (state !== kept || settled !== state.settled || pages !== state.pages) setKept({ ...state, settled, pages });

  return {
    answer,
    page: turning ? settled : state.asked,
    pages,
    loadingPage: turning ? state.asked : null,
    isLoading: answer === undefined && query.isPending,
    error: answer === undefined ? query.error : null,
    staleSince: answer !== undefined && !turning && query.isRefetchError ? query.dataUpdatedAt : null,
    retry: () => {
      void query.refetch();
    },
    goTo: (target) => {
      const next = Math.min(pages, Math.max(1, Math.floor(target)));
      if (next !== state.asked) setKept({ ...state, settled, pages, asked: next });
    },
  };
}
