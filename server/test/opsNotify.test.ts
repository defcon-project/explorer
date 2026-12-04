import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const notifyScript = path.resolve(__dirname, '../../scripts/ops/notify-failure.sh');
// As in opsBackup.test.ts: a local run on Windows names Git Bash's usr/bin/bash.exe.
const bash = process.env.OPS_TEST_BASH ?? 'bash';
const canRun = process.platform === 'linux' || Boolean(process.env.OPS_TEST_BASH);

const TOKEN = '123456:AAbb-cc_DD';
const CHAT = '424242';

// curl stands in for the real one: it records its arguments, one per line, and the
// configuration it reads from its standard input, and exits with STUB_CURL_EXIT.
const CURL_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$STUB_DIR/curl-args"
if [[ " $* " == *" --config - "* ]]; then cat > "$STUB_DIR/curl-config"; fi
exit "\${STUB_CURL_EXIT:-0}"
`;

const posix = (file: string) => file.split(path.sep).join('/');

describe.skipIf(!canRun)('the failure alert script', { timeout: 30_000 }, () => {
  let root: string;
  let stubs: string;
  let envFile: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ops-notify-'));
    stubs = path.join(root, 'bin');
    mkdirSync(stubs);
    writeFileSync(path.join(stubs, 'curl'), CURL_STUB);
    chmodSync(path.join(stubs, 'curl'), 0o755);
    envFile = path.join(root, '.env');
    writeFileSync(envFile, `MONGODB_URI=mongodb://127.0.0.1:27017/x\nTELEGRAM_BOT_TOKEN=${TOKEN}\nTELEGRAM_ADMIN_ID=${CHAT}\n`);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (args: string[], env: Record<string, string> = {}) => spawnSync(bash, [posix(notifyScript), ...args], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${posix(stubs)}:${process.env.PATH}`, STUB_DIR: posix(root), ...env },
  });
  const curlArgs = () => readFileSync(path.join(root, 'curl-args'), 'utf8').trimEnd().split('\n');
  const curlCalled = () => existsSync(path.join(root, 'curl-args'));

  it('sends the unit, the host and the time to the admin chat, with the token only on curl\'s standard input', () => {
    const result = run(['--env-file', posix(envFile), 'deftrack-backup']);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Alert sent for deftrack-backup');
    const args = curlArgs();
    expect(args).toEqual(expect.arrayContaining(['--config', '-', '--fail', `chat_id=${CHAT}`]));
    const text = args.find((arg) => arg.startsWith('text='));
    expect(text).toMatch(/^text=DefTrack alert: deftrack-backup failed on \S+ at \d{4}-\d\d-\d\d \d\d:\d\d UTC\. Details: journalctl -u deftrack-backup -n 50$/);
    expect(args.join('\n')).not.toContain(TOKEN);
    expect(readFileSync(path.join(root, 'curl-config'), 'utf8')).toBe(`url = "https://api.telegram.org/bot${TOKEN}/sendMessage"\n`);
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });

  it('reads quoted values, surrounding blanks and Windows line ends, and the last line of a key wins', () => {
    writeFileSync(envFile, `TELEGRAM_BOT_TOKEN=1:old\r\nTELEGRAM_BOT_TOKEN= "${TOKEN}"\r\nTELEGRAM_ADMIN_ID=' ${CHAT} ' \r\n`);

    const result = run(['--env-file', posix(envFile), 'deftrack-restore-check']);

    expect(result.status, result.stderr).toBe(0);
    expect(curlArgs()).toContain(`chat_id=${CHAT}`);
    expect(readFileSync(path.join(root, 'curl-config'), 'utf8')).toContain(`/bot${TOKEN}/`);
  });

  it('stops without sending when the bot is not configured', () => {
    writeFileSync(envFile, `TELEGRAM_ADMIN_ID=${CHAT}\n`);

    const result = run(['--env-file', posix(envFile), 'deftrack-backup']);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Set TELEGRAM_BOT_TOKEN and TELEGRAM_ADMIN_ID');
    expect(curlCalled()).toBe(false);
  });

  it('refuses a malformed token or a chat id the app would not take, without printing the token', () => {
    writeFileSync(envFile, `TELEGRAM_BOT_TOKEN=no-id:Shape.Wrong\nTELEGRAM_ADMIN_ID=${CHAT}\n`);
    const badToken = run(['--env-file', posix(envFile), 'deftrack-backup']);
    expect(badToken.status).toBe(1);
    expect(badToken.stderr).toContain('does not look like a bot token');
    expect(badToken.stderr).not.toContain('Shape.Wrong');

    for (const chat of ['@someone', '-100424242', '0']) {
      writeFileSync(envFile, `TELEGRAM_BOT_TOKEN=${TOKEN}\nTELEGRAM_ADMIN_ID=${chat}\n`);
      const badChat = run(['--env-file', posix(envFile), 'deftrack-backup']);
      expect(badChat.status, chat).toBe(1);
      expect(badChat.stderr).toContain('is not a Telegram user id');
    }
    expect(curlCalled()).toBe(false);
  });

  it('fails when Telegram does not take the message', () => {
    const result = run(['--env-file', posix(envFile), 'deftrack-backup'], { STUB_CURL_EXIT: '22' });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Telegram did not take the alert for deftrack-backup');
    expect(result.stderr).not.toContain(TOKEN);
  });

  it('prints the message on a dry run and sends nothing', () => {
    const result = run(['--env-file', posix(envFile), '--dry-run', 'deftrack-backup']);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('Dry run, not sent: DefTrack alert: deftrack-backup failed on');
    expect(curlCalled()).toBe(false);
  });

  it('refuses a missing or odd unit name and an unreadable environment file', () => {
    const none = run(['--env-file', posix(envFile)]);
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('Name the unit that failed');

    const odd = run(['--env-file', posix(envFile), 'backup; rm -rf /']);
    expect(odd.status).toBe(1);
    expect(odd.stderr).toContain('Not a unit name');

    const missing = run(['--env-file', posix(path.join(root, 'absent.env')), 'deftrack-backup']);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Cannot read');
    expect(curlCalled()).toBe(false);
  });
});
