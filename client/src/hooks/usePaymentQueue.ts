import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { upToBlock, type KnownBlock, type PageQueue } from '../components/payouts/payoutModel';
import { fetchPaymentQueue, fetchStats, fetchSyncStatus } from '../services/api';

/**
 * The newest block the page knows of, from the two answers behind the header's height. The header
 * keeps them fresh on every page; this only reads them (`enabled: false` never asks the server).
 */
function useNewestBlock(): KnownBlock | null {
  const stats = useQuery({ queryKey: ['stats'], queryFn: fetchStats, enabled: false }).data;
  const synced = useQuery({ queryKey: ['header-sync-status'], queryFn: fetchSyncStatus, enabled: false }).data?.lastSyncedHeight ?? 0;
  const indexed = stats?.blockHeight ?? 0;
  const time = stats?.lastBlockTime ?? null;
  return useMemo(() => {
    const height = Math.max(indexed, synced);
    return height > 0 ? { height, time: indexed === height ? time : null } : null;
  }, [indexed, synced, time]);
}

/**
 * The masternode payment order, one copy for every view on the page, counted from the newest block
 * the page knows. Each new block moves the order: AutoRefreshContext asks again then, by this key.
 */
export function usePaymentQueue(): { queue: PageQueue | undefined; isPending: boolean } {
  const { data, isPending } = useQuery({
    queryKey: ['masternode-payments'],
    queryFn: fetchPaymentQueue,
    staleTime: 60_000,
  });
  const newest = useNewestBlock();
  const queue = useMemo(() => (data ? upToBlock(data, newest) : undefined), [data, newest]);
  return { queue, isPending };
}
