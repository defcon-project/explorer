import { useState, type CSSProperties, type PointerEvent } from 'react';
import { axisTop, trendColumns, trendLines, trendSummary, type TrendDefinition, type TrendPoint } from './trendModel';

/**
 * One figure over the days of the period, drawn from zero. Above the chart stand the latest day, or
 * the one under the pointer, and the average; a finger can be drawn along the chart too.
 */
export default function TrendChart({ trend, points }: { trend: TrendDefinition; points: TrendPoint[] }) {
  const [active, setActive] = useState<number | null>(null);
  const summary = trendSummary(points);
  const top = axisTop(points);
  const last = points.length - 1;
  const point = active != null ? points[Math.min(active, last)] : null;
  const named = point ?? summary?.latest;

  const follow = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = box.width > 0 ? (event.clientX - box.left) / box.width : 0;
    setActive(Math.round(Math.min(1, Math.max(0, share)) * last));
  };

  return (
    <figure className="trend">
      <figcaption>
        <h3 className="trend-title">{trend.title}</h3>
        <p className="trend-readout">
          {summary && named ? (
            <>
              <strong>{named.value == null ? 'Not known' : trend.text(named.value)}</strong> on {named.date}
              <span>Average {trend.text(summary.average)}</span>
            </>
          ) : (
            'Not known in this period'
          )}
        </p>
      </figcaption>
      {summary && (
        <>
          <div
            className="trend-plot"
            role="img"
            aria-label={`${trend.title}, each day from ${points[0].date} to ${points[last].date}. Lowest ${trend.text(summary.lowest.value)} on ${summary.lowest.date}, highest ${trend.text(summary.highest.value)} on ${summary.highest.date}. The numbers are in the table below the charts.`}
            onPointerMove={follow}
            onPointerDown={follow}
            onPointerLeave={() => setActive(null)}
          >
            <span className="trend-top" aria-hidden="true">{trend.text(top)}</span>
            <svg viewBox={`0 0 ${Math.max(1, last)} 100`} preserveAspectRatio="none" aria-hidden="true">
              {trend.columns
                ? trendColumns(points, top).map((column) => <path key={column} className="trend-column" d={column} />)
                : trendLines(points, top).map((line) => <path key={line} d={line} />)}
            </svg>
            {point && (
              <span className="trend-cursor" style={{ '--trend-x': last > 0 ? Math.min(active ?? 0, last) / last : 0, '--trend-y': point.value == null ? 0 : point.value / top } as CSSProperties}>
                {point.value != null && <i />}
              </span>
            )}
          </div>
          <p className="trend-axis" aria-hidden="true"><span>{points[0].date}</span><span>{points[last].date}</span></p>
        </>
      )}
      <p className="trend-note">{trend.note}</p>
    </figure>
  );
}
