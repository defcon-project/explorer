import { useState } from 'react';
import { HiOutlineClock } from 'react-icons/hi2';
import { zoneName, type ClockOptions } from './payoutModel';

const LOCAL: ClockOptions = {};
const UTC: ClockOptions = { timeZone: 'UTC' };

/** Times start in the visitor's own zone, taken from the browser; the button below switches them to UTC and back. */
export function useClockZone() {
  const [utc, setUtc] = useState(false);
  return { utc, clock: utc ? UTC : LOCAL, toggle: () => setUtc((current) => !current) };
}

export default function ZoneToggle({ utc, onToggle }: { utc: boolean; onToggle: () => void }) {
  const zone = zoneName();
  return (
    <button
      type="button"
      className="payout-zone"
      onClick={onToggle}
      title={utc ? `Show the times in your zone (${zone})` : 'Show the times in UTC'}
    >
      <HiOutlineClock aria-hidden="true" />
      {utc ? 'UTC' : `Your time: ${zone}`}
    </button>
  );
}
