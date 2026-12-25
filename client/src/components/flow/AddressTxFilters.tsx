import { useEffect, useRef, useState } from 'react';
import { ADDRESS_CSV_MAX_ROWS } from '@defcon/shared';
import { HiOutlineArrowDownTray } from 'react-icons/hi2';
import { formatNumber } from '../../utils/formatters';
import FilterChips, { type FilterChipOption } from '../ui/FilterChips';
import { FIRST_DAY, isDay, isFiltered, type AddressTxFilter, type TxKindFilter } from './addressTxFilter';

const KINDS: FilterChipOption<TxKindFilter | 'all'>[] = [
  { value: 'all', label: 'All' },
  { value: 'received', label: 'Received' },
  { value: 'sent', label: 'Sent' },
  { value: 'stake', label: 'Stakes' },
  { value: 'reward', label: 'Rewards' },
];

/** A date changes with every key: the list follows once the visitor has stopped typing. */
const TYPING_PAUSE_MS = 500;

function DayField({ label, day, onChange }: { label: string; day: string; onChange: (day: string) => void }) {
  const [typed, setTyped] = useState(day);
  // A change from outside, such as the browser's Back, replaces what is typed.
  const [shown, setShown] = useState(day);
  if (day !== shown) {
    setShown(day);
    setTyped(day);
  }
  const pause = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(pause.current), []);
  const latestChange = useRef(onChange);
  latestChange.current = onChange;

  return (
    <label className="address-tx-day">
      <span>{label}</span>
      <input
        type="date"
        min={FIRST_DAY}
        // Without it a year takes six digits, and typing 2026 does not go on to the month.
        max="9999-12-31"
        value={typed}
        onChange={({ target }) => {
          const next = target.value;
          setTyped(next);
          window.clearTimeout(pause.current);
          // Empty is a choice only when nothing is left in the field; half a date is not one yet.
          if (next === '' ? target.validity.badInput : !isDay(next)) return;
          pause.current = window.setTimeout(() => latestChange.current(next), TYPING_PAUSE_MS);
        }}
        onBlur={({ target }) => {
          // Half a date, or an unfinished year, gives way to the day the list is of.
          if (target.validity.badInput || (typed && !isDay(typed))) setTyped(day);
        }}
      />
    </label>
  );
}

interface AddressTxFiltersProps {
  filter: AddressTxFilter;
  onChange: (filter: AddressTxFilter) => void;
  /** How many transactions are listed, on all pages together; null while that is not known. */
  listed: number | null;
  /** Where the listed transactions can be downloaded as a file. */
  csvUrl: string;
}

/** What the transaction list of an address shows: one kind of transaction, and the days they are of. */
export default function AddressTxFilters({ filter, onChange, listed, csvUrl }: AddressTxFiltersProps) {
  const found = isFiltered(filter) ? listed : null;
  // Clearing starts the date fields anew: a day typed a moment before is dropped too, instead of coming back.
  const [cleared, setCleared] = useState(0);
  const clear = () => {
    setCleared(cleared + 1);
    onChange({});
  };
  return (
    <div className="address-tx-filters">
      <FilterChips
        options={KINDS}
        value={filter.kind ?? 'all'}
        onChange={(kind) => onChange({ ...filter, kind: kind === 'all' ? undefined : kind })}
        label="Kind of transaction"
      />
      <div className="address-tx-days" role="group" aria-label="Days, in UTC">
        <DayField key={`from-${cleared}`} label="From" day={filter.from ?? ''} onChange={(from) => onChange({ ...filter, from })} />
        <DayField key={`to-${cleared}`} label="To" day={filter.to ?? ''} onChange={(to) => onChange({ ...filter, to })} />
        <span className="address-tx-days-zone">UTC</span>
      </div>
      {isFiltered(filter) && (
        <button type="button" className="btn btn-sm btn-secondary" onClick={clear}>
          Clear filters
        </button>
      )}
      {/* Always present, so that a change of the filter is heard. */}
      <span className="address-tx-found" role="status">
        {found != null ? `${formatNumber(found)} matching transaction${found === 1 ? '' : 's'}` : ''}
      </span>
      {listed != null && listed > 0 && (
        <a className="btn btn-sm btn-secondary address-tx-csv" href={csvUrl} download>
          <HiOutlineArrowDownTray aria-hidden="true" /> Download CSV{listed > ADDRESS_CSV_MAX_ROWS && ` (newest ${formatNumber(ADDRESS_CSV_MAX_ROWS)})`}
        </a>
      )}
      {filter.kind === 'reward' && (
        <p className="address-tx-hint">Block rewards paid to this address, such as masternode payments. What a stake earned is listed with the stakes.</p>
      )}
    </div>
  );
}
