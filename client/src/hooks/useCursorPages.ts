import { useState } from 'react';
import { keepPreviousData, useQuery, type QueryKey } from '@tanstack/react-query';

interface CursorPagesOptions<TCursor, TAnswer> {
  /** The query key of the page a cursor opens; `null` opens the first page. */
  queryKey: (cursor: TCursor | null) => QueryKey;
  queryFn: (cursor: TCursor | null) => Promise<TAnswer>;
  /** Where the page after this answer starts; `null` when the answer is the last page. */
  nextCursor: (answer: TAnswer) => TCursor | null;
}

export interface CursorPages<TAnswer> {
  /** The answer on screen: the asked page's own, or the page before standing in while it loads. */
  answer: TAnswer | undefined;
  /** The page the rows on screen belong to; with no rows, the page that was asked for. */
  page: number;
  /** The page that is loading while another page's rows stand in for it, otherwise `null`. */
  loadingPage: number | null;
  /** Nothing to show yet: the first answer has not arrived. */
  isLoading: boolean;
  /** Why the asked page has nothing to show. A failed refresh of rows on screen is not reported. */
  error: unknown;
  retry: () => void;
  /** There is another page to step to, or one is loading. */
  hasPager: boolean;
  canGoBack: boolean;
  canGoNext: boolean;
  goBack: () => void;
  goNext: () => void;
}

/**
 * Page turns of a list that the server pages with a cursor: each answer says where the next page
 * starts, and the number of pages is not known.
 *
 * The rows of the page before stay on screen while a page loads. Until its own answer arrives the
 * pager names the page of the rows on screen and takes no step: a step would start from the
 * stand-in answer, whose "next" is the page already being loaded.
 */
export function useCursorPages<TCursor, TAnswer>({
  queryKey,
  queryFn,
  nextCursor,
}: CursorPagesOptions<TCursor, TAnswer>): CursorPages<TAnswer> {
  // The cursor of every page after the first that the visitor stepped to, in order.
  const [trail, setTrail] = useState<TCursor[]>([]);
  const cursor = trail.length > 0 ? trail[trail.length - 1] : null;
  const askedPage = trail.length + 1;

  const query = useQuery({
    queryKey: queryKey(cursor),
    queryFn: () => queryFn(cursor),
    placeholderData: keepPreviousData,
  });
  const answer = query.data;
  const turning = query.isPlaceholderData;

  // The page whose own rows were last on screen: a stand-in answer is that page's.
  const [settledPage, setSettledPage] = useState(askedPage);
  if (answer !== undefined && !turning && settledPage !== askedPage) setSettledPage(askedPage);

  const next = answer !== undefined && !turning ? nextCursor(answer) : null;
  const canGoBack = !turning && trail.length > 0;
  const canGoNext = next != null;

  return {
    answer,
    page: turning ? settledPage : askedPage,
    loadingPage: turning ? askedPage : null,
    isLoading: answer === undefined && query.isPending,
    error: answer === undefined ? query.error : null,
    retry: () => {
      void query.refetch();
    },
    // A step back to a first page that has to be loaded again is a turn with no page before or after.
    hasPager: askedPage > 1 || canGoNext || turning,
    canGoBack,
    canGoNext,
    goBack: () => {
      if (canGoBack) setTrail((steps) => steps.slice(0, -1));
    },
    goNext: () => {
      if (next != null) setTrail((steps) => [...steps, next]);
    },
  };
}
