import { describe, expect, it } from 'vitest';
import { endsBeforeItStarts, isDay, isFiltered, readTxFilter, writeTxFilter } from '../../client/src/components/flow/addressTxFilter';
import { addressTxConditions, addressTxFilterSchema } from '../src/domain/transactions/addressTxFilter';

// What the filters find is tested against a database (addressTxFilter.integration.test.ts), which the
// CI does not have; these are the parts that need none.

const ADDRESS = 'DNSSwp3CWfyus5h8TSBvJHFoTUASQCF8Rj';
const at = (iso: string) => Date.parse(iso) / 1000;
const read = (query: Record<string, unknown>) => {
  const parsed = addressTxFilterSchema.safeParse(query);
  return parsed.success ? parsed.data : parsed.error.issues[0].message;
};

describe('the filters of an address\'s transactions, as the server reads them', () => {
  it('takes a day as its first second in UTC, and nothing for an empty or missing part', () => {
    expect(read({ kind: 'stake', from: '2026-12-01', to: '2026-12-24' })).toEqual({ kind: 'stake', from: at('2026-12-01T00:00:00Z'), to: at('2026-12-24T00:00:00Z') });
    expect(read({ kind: '', from: '', to: undefined })).toEqual({});
    expect(read({ from: '2028-02-29', to: '2028-02-29' })).toMatchObject({ from: at('2028-02-29T00:00:00Z') });
  });

  it.each([
    [{ kind: 'spent' }, 'kind must be received, sent, stake or reward'],
    [{ kind: ['sent', 'stake'] }, 'kind must be received, sent, stake or reward'],
    [{ from: '2026-02-30' }, 'from and to must be days, such as 2026-12-31'],
    [{ to: '2026-13-01' }, 'from and to must be days, such as 2026-12-31'],
    [{ to: '2026-12-24T10:00:00Z' }, 'from and to must be days, such as 2026-12-31'],
    [{ from: { $gt: '' } }, 'from and to must be days, such as 2026-12-31'],
    [{ from: '2026-12-24', to: '2026-12-23' }, 'from must not be after to'],
  ])('refuses %j', (query, message) => {
    expect(read(query)).toBe(message);
  });

  it('asks for both days in full, and for nothing at all without a filter', () => {
    expect(addressTxConditions(ADDRESS, {})).toBeNull();
    expect(addressTxConditions(ADDRESS, { from: at('2026-12-01T00:00:00Z'), to: at('2026-12-24T00:00:00Z') })).toEqual({
      blocktime: { $gte: at('2026-12-01T00:00:00Z'), $lt: at('2026-12-25T00:00:00Z') },
    });
    expect(addressTxConditions(ADDRESS, { kind: 'reward', to: at('2026-12-24T00:00:00Z') })).toEqual({ isCoinbase: true, blocktime: { $lt: at('2026-12-25T00:00:00Z') } });
  });
});

describe('the filters in the URL of the address page', () => {
  it('are read back as they were written, beside what else is in the URL', () => {
    const filter = { kind: 'sent', from: '2026-12-01', to: '2026-12-24' } as const;
    const params = writeTxFilter(new URLSearchParams('ref=wallet&kind=stake'), filter);
    expect(params.toString()).toBe('ref=wallet&kind=sent&from=2026-12-01&to=2026-12-24');
    expect(readTxFilter(params)).toEqual(filter);
    expect(writeTxFilter(params, {}).toString()).toBe('ref=wallet');
    expect(params.get('kind')).toBe('sent');
  });

  it('count for nothing where they make no sense, so that the server is never asked for them', () => {
    expect(readTxFilter(new URLSearchParams('kind=spent&from=2026-02-30&to=0202-12-01'))).toEqual({});
    expect(['1999-12-31', '2026-2-3', '2026-02-29', '12026-01-01', ''].map(isDay)).toEqual([false, false, false, false, false]);
    expect(isDay('2028-02-29')).toBe(true);
  });

  it('know an empty filter, and a period that ends before it starts', () => {
    expect([isFiltered({}), isFiltered({ kind: undefined, from: '' }), isFiltered({ to: '2026-12-24' })]).toEqual([false, false, true]);
    expect([['2026-12-24', '2026-12-23'], ['2026-12-24', '2026-12-24'], ['2026-12-24', undefined]].map(([from, to]) => endsBeforeItStarts({ from, to }))).toEqual([true, false, false]);
  });
});
