import TimeText from './TimeText';

/** One line above data whose latest refresh failed: the data stays on screen, with its age. */
export default function RefreshFailedNote({ since }: { since: number }) {
  return (
    <p className="refresh-failed-note" role="status">
      Could not refresh. Showing data from <TimeText value={since} />.
    </p>
  );
}
