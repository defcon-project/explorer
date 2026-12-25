import { Link } from 'react-router-dom';
import CopyButton from '../ui/CopyButton';
import OwnLabel from '../ui/OwnLabel';
import type { SpecialTxView } from './specialTxModel';

/** What a special transaction does: a sentence, and the masternode, keys, addresses or quorum it names. */
export default function SpecialTxDetail({ view }: { view: SpecialTxView }) {
  return (
    <section className="tx-special" aria-labelledby="tx-special-title">
      <h2 id="tx-special-title" className="tx-section-title">What this transaction does</h2>
      <p className="tx-special-summary">{view.summary}</p>
      <dl className="tx-technical-list">
        {view.facts.map(({ label, text, href, full, copy }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>
              {href ? <Link to={href} className="mono" title={full}>{text}</Link> : <span className="mono" title={full}>{text}</span>}
              <OwnLabel id={full ?? text} />
              {copy && full && <CopyButton value={full} label={label.toLowerCase()} />}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
