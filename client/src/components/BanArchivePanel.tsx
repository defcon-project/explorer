import { useQuery } from '@tanstack/react-query';
import { HiOutlineArchiveBox, HiOutlineArrowDownTray } from 'react-icons/hi2';
import { banArchiveDownloadUrl, fetchBanArchive } from '../services/api';
import type { PoseBanArchiveView } from '../types/api';
import { formatNumber, formatUtcDate } from '../utils/formatters';
import TimeText from './ui/TimeText';

type FrozenArchive = Extract<PoseBanArchiveView['archive'], { status: 'frozen' }>;
type EraSummary = FrozenArchive['eras'][number];

const ERA_LABEL: Record<EraSummary['era'], string> = {
  'pre-q60': 'Before Q60',
  q60: 'Q60 era',
  unknown: 'Ban block unknown',
};

/** One query for the page and the panel: the era decides the page's labels, the archive fills the panel. */
export function useBanArchive(paused: boolean) {
  return useQuery({
    queryKey: ['ban-archive'],
    queryFn: fetchBanArchive,
    staleTime: 60_000,
    refetchInterval: paused ? false : 300_000,
    retry: false,
  });
}

function count(value: number, one: string, many = `${one}s`): string {
  return `${formatNumber(value)} ${value === 1 ? one : many}`;
}

function blockRange(era: EraSummary): string {
  if (era.fromHeight != null && era.toHeight != null) return `blocks ${formatNumber(era.fromHeight)}–${formatNumber(era.toHeight)}`;
  if (era.toHeight != null) return `blocks up to ${formatNumber(era.toHeight)}`;
  return 'no ban block recorded';
}

function EraLine({ era }: { era: EraSummary }) {
  const period = era.firstAt && era.lastAt ? `${formatUtcDate(era.firstAt)} – ${formatUtcDate(era.lastAt)}` : 'no events';
  return <li data-era={era.era}>
    <strong>{ERA_LABEL[era.era]}</strong> · {blockRange(era)} · {count(era.confirmedEvents, 'confirmed ban')} on{' '}
    {count(era.uniqueNodes, 'node')} · {count(era.waves, 'wave')}{era.waves > 0 && `, largest ${count(era.largestWave, 'node')}`} · {period}
    {era.events > era.confirmedEvents && <> · {count(era.events - era.confirmedEvents, 'more event')} seen only as already banned</>}
  </li>;
}

function FrozenView({ archive }: { archive: FrozenArchive }) {
  const eras = archive.eras.filter((era) => era.era === 'q60' || era.events > 0);
  return <>
    <ul className="bd-archive-eras">{eras.map((era) => <EraLine key={era.era} era={era} />)}</ul>
    <div className="bd-archive-downloads">
      <a className="bd-icon-btn" href={banArchiveDownloadUrl('csv')} download><HiOutlineArrowDownTray /> <span>Download CSV</span></a>
      <a className="bd-icon-btn" href={banArchiveDownloadUrl('json')} download><HiOutlineArrowDownTray /> <span>Download JSON</span></a>
    </div>
    <p className="mnh-panel-sub">
      Frozen at block {formatNumber(archive.cutoffHeight)}, the v23.1 activation (<TimeText value={archive.cutoffAt} />).
      It holds the {count(archive.rows, 'ban event')} deftrack still kept then; the 90-day retention had
      already removed older ones. The ban block decides the era. Waves use the default grouping
      ({archive.waveWindowMinutes} minutes, {archive.waveMinNodes} nodes). The files never change.
    </p>
    <p className="mnh-panel-sub bd-archive-hash">
      SHA-256 CSV <code>{archive.csvSha256}</code><br />SHA-256 JSON <code>{archive.jsonSha256}</code>
    </p>
  </>;
}

export function BanArchivePanel({ query }: { query: ReturnType<typeof useBanArchive> }) {
  const data = query.isError ? undefined : query.data;
  const archive = data?.archive;
  return <section id="archive" className="mnh-panel bd-section bd-archive-panel" aria-label="Ban archive before v23.1">
    <div className="mnh-panel-header">
      <h2 className="mnh-panel-title"><HiOutlineArchiveBox /> Archive: ban waves before v23.1</h2>
    </div>
    {query.isError ? <div className="mnh-empty">Archive status unavailable. Refresh to retry.</div>
      : !archive ? <div className="mnh-empty">Loading archive status…</div>
      : archive.status === 'frozen' ? <FrozenView archive={archive} />
      : archive.status === 'pending' ? <p className="mnh-panel-sub">
        The v23.1 upgrade activates at block {formatNumber(data.era.v231Height ?? 0)}. A few blocks later, at block{' '}
        {formatNumber(archive.freezesAtHeight)}, the ban events recorded before it are frozen here as a CSV and a JSON
        file. Until then they stay in the views above.
      </p>
      : <p className="mnh-panel-sub">
        The ban events recorded before v23.1 are frozen here once the upgrade activates. The node does not report
        the activation block yet.
      </p>}
  </section>;
}
