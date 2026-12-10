import { getDashboardBootPayload } from '../routes/dashboard.routes';
import { getStatsPayload } from '../routes/stats.routes';
import { renderBootData } from '../utils/bootData';
import { normalizeSpaShellPath } from '../utils/spaShellCache';

/**
 * Embeds the first-paint API payloads into the SPA shell so the client can render real data
 * before its first fetch. The client seeds these into the React Query cache as already-stale
 * entries, so it still revalidates at once; that is why the home page overview may be a kept
 * snapshot (see getDashboardBootPayload) and the HTML does not wait for a rebuild.
 */
export async function buildBootScript(pathname: string): Promise<string> {
  try {
    const wantsDashboard = normalizeSpaShellPath(pathname) === '/';
    const [stats, overview] = await Promise.all([
      getStatsPayload().catch(() => null),
      wantsDashboard ? getDashboardBootPayload().catch(() => null) : Promise.resolve(null),
    ]);

    const boot: Record<string, unknown> = {};
    if (stats?.data) boot.stats = stats.data;
    if (overview?.data) boot.dashboardOverview = overview.data;
    if (Object.keys(boot).length === 0) return '';

    return renderBootData(boot);
  } catch {
    return '';
  }
}
