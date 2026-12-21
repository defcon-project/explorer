import { Link } from 'react-router-dom';
import { HiOutlineCheck, HiOutlineClock, HiOutlineMinus, HiOutlineXMark } from 'react-icons/hi2';
import { blockPath } from '../../utils/routes';
import TimeText from '../ui/TimeText';
import type { TxLiveView, TxStep, TxStepState } from './txLiveModel';
import './txLive.css';

const MARK: Record<TxStepState, typeof HiOutlineCheck> = {
  done: HiOutlineCheck,
  waiting: HiOutlineClock,
  later: HiOutlineMinus,
  unknown: HiOutlineMinus,
  stopped: HiOutlineXMark,
};
/** For screen readers, where the mark's shape and colour say nothing. */
const STATE_WORD: Record<TxStepState, string> = {
  done: 'done',
  waiting: 'waiting',
  later: 'not yet',
  unknown: 'not known',
  stopped: 'stopped',
};

function StepDetail({ step }: { step: TxStep }) {
  if (step.at != null) return <TimeText value={step.at * 1000} />;
  if (step.blockHeight != null) return <Link to={blockPath(step.blockHeight)} className="hash">{step.detail}</Link>;
  return <>{step.detail}</>;
}

/** The way of a transaction into the chain, as the explorer's own node saw it. */
export default function TxLiveStatus({ view }: { view: TxLiveView }) {
  return (
    <section className="tx-live" aria-labelledby="tx-live-title">
      <h2 id="tx-live-title" className="sr-only">Status</h2>
      <ol className="tx-steps">
        {view.steps.map((step) => {
          const Mark = MARK[step.state];
          return (
            <li key={step.key} className={`tx-step ${step.state}`} data-step={step.key}>
              <span className="tx-step-mark" aria-hidden="true"><Mark /></span>
              <span className="tx-step-text">
                <span className="tx-step-label">
                  {step.label}
                  <span className="sr-only">: {STATE_WORD[step.state]}</span>
                </span>
                <span className="tx-step-detail"><StepDetail step={step} /></span>
              </span>
            </li>
          );
        })}
      </ol>
      {view.stale && (
        <p className="tx-live-note warning" role="status">
          Live status unavailable
          {view.checkedAt != null && <> since <TimeText value={view.checkedAt * 1000} /></>}
          : our node cannot be asked right now. This is what it last reported.
        </p>
      )}
      {view.note && <p className="tx-live-note">{view.note}</p>}
    </section>
  );
}
