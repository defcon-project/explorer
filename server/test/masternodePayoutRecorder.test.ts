import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MasternodePayoutRecorder } from '../src/services/masternodePayout.service';
import { logger } from '../src/utils/logger';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

describe('the payout recorder as a background task', () => {
  let recorder: MasternodePayoutRecorder;

  beforeEach(() => {
    vi.useFakeTimers();
    recorder = new MasternodePayoutRecorder();
  });
  afterEach(() => {
    recorder.stop();
    vi.useRealTimers();
  });

  it('leaves the node alone for five minutes after an error, with one line in the log, and then goes on', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation((() => logger) as never);
    const record = vi.spyOn(recorder, 'record').mockRejectedValue(new Error('RPC masternode: masternode payments needs -txindex for this block'));
    await recorder.start();
    await vi.advanceTimersByTimeAsync(4 * MINUTE + 55 * SECOND);
    expect(record).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('could not be recorded');

    record.mockResolvedValue(undefined);
    await vi.advanceTimersByTimeAsync(15 * SECOND);
    expect(record).toHaveBeenCalledTimes(2);
    // Back to following the chain every 20 seconds.
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(record).toHaveBeenCalledTimes(5);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
