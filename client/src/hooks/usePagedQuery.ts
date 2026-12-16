import { useState } from 'react';
import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';

interface PagedQueryOptions<TAnswer> {
  /** The query key of a page. */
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
  const [askedPage, setAskedPage] = useState(1);

  const query = useQuery({
    queryKey: queryKey(askedPage),
    queryFn: () => queryFn(askedPage),
    placeholderData: keepPreviousData,
    enabled,
    // Only what the caller gives: an option set to undefined would replace the client's default.
    ...(staleTime === undefined ? {} : { staleTime }),
    ...(refetchInterval === undefined ? {} : { refetchInterval }),
  });
  const answer = query.data;
  const turning = query.isPlaceholderData;

  // The page whose own rows were last on screen: a stand-in answer is that page's.
  const [settledPage, setSettledPage] = useState(askedPage);
  if (answer !== undefined && !turning && settledPage !== askedPage) setSettledPage(askedPage);

  // A page that failed has no answer of its own; the pager keeps the count it last had.
  const answeredPages = answer !== undefined ? pageCount(pagesOf(answer)) : null;
  const [knownPages, setKnownPages] = useState(1);
  if (answeredPages != null && answeredPages !== knownPages) setKnownPages(answeredPages);
  const pages = answeredPages ?? knownPages;

  return {
    answer,
    page: turning ? settledPage : askedPage,
    pages,
    loadingPage: turning ? askedPage : null,
    isLoading: answer === undefined && query.isPending,
    error: answer === undefined ? query.error : null,
    staleSince: answer !== undefined && !turning && query.isRefetchError ? query.dataUpdatedAt : null,
    retry: () => {
      void query.refetch();
    },
    goTo: (target) => {
      const next = Math.min(pages, Math.max(1, Math.floor(target)));
      if (next !== askedPage) setAskedPage(next);
    },
  };
}
