import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { isNotFoundError, retryFailedRequestOnce } from '../components/flow/flowModel';

/** A block or a transaction on an open page. `replaced`: the server had it, and no longer does. */
export type ChainRecord<T> = T & { replaced?: boolean };

interface ChainRecordOptions<T> {
  queryKey: QueryKey;
  queryFn: () => Promise<T>;
  enabled?: boolean;
  /** What the page keeps when the server answers "not found" for the record it shows; by default the record, marked as replaced. */
  whenGone?: (known: ChainRecord<T>, error: unknown) => ChainRecord<T>;
  /** How often the record on screen is asked for again on its own, in milliseconds; false: never. */
  refetchInterval?: (record: ChainRecord<T> | undefined) => number | false;
}

/**
 * One block or transaction of the chain, for the page that shows it. The daemon can replace the
 * last blocks; the server then answers "not found" for what the page already shows. The page keeps
 * it, marked as replaced, and drops the mark when the server has it again.
 *
 * The mark is part of the query's data, not read from its last error: a refresh that fails for
 * another reason says nothing about the record and must not make it look confirmed again.
 */
export function useChainRecord<T extends object>({ queryKey, queryFn, enabled = true, whenGone, refetchInterval }: ChainRecordOptions<T>) {
  const queryClient = useQueryClient();
  return useQuery<ChainRecord<T>>({
    queryKey,
    queryFn: async () => {
      try {
        return await queryFn();
      } catch (error) {
        const known = queryClient.getQueryData<ChainRecord<T>>(queryKey);
        if (known && isNotFoundError(error)) return whenGone ? whenGone(known, error) : { ...known, replaced: true };
        throw error;
      }
    },
    enabled,
    refetchInterval: refetchInterval ? (query) => refetchInterval(query.state.data) : false,
    retry: retryFailedRequestOnce,
  });
}
