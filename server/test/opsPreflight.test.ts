import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');
const preflight = path.join(repoRoot, 'scripts/ops/preflight.sh');
// As in opsDeploy.test.ts: a local run on Windows names Git Bash's usr/bin/bash.exe.
const bash = process.env.OPS_TEST_BASH ?? 'bash';
const canRun = process.platform === 'linux' || Boolean(process.env.OPS_TEST_BASH);

const runningMajor = Number(process.versions.node.split('.')[0]);
const posix = (file: string) => file.split(path.sep).join('/');

describe('the Node version the release needs', () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));

  it('is named in package.json as a lowest major, the one CI runs in .node-version', () => {
    const pinnedMajor = readFileSync(path.join(repoRoot, '.node-version'), 'utf8').trim().split('.')[0];

    expect(pkg.engines?.node).toBe(`>=${pinnedMajor}`);
    // npm ci reads the lockfile; it must say the same.
    expect(lock.packages[''].engines).toEqual(pkg.engines);
  });
});

describe.skipIf(!canRun)('preflight and the Node version', { timeout: 30_000 }, () => {
  let root: string;
  let app: string;
  let stubs: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'ops-preflight-'));
    app = path.join(root, 'app');
    stubs = path.join(root, 'bin');
    mkdirSync(app);
    mkdirSync(stubs);
    // No real service on the test host.
    writeFileSync(path.join(stubs, 'systemctl'), '#!/usr/bin/env bash\necho active\n');
    chmodSync(path.join(stubs, 'systemctl'), 0o755);
    writeFileSync(path.join(app, '.env'), 'MONGODB_URI=mongodb://fixture.invalid/x\nRPC_HOST=x\nRPC_PORT=1\nRPC_USER=x\nRPC_PASS=x\n');
    execFileSync('git', ['init', '-q', '-b', 'main', posix(app)]);
    execFileSync('git', ['-C', posix(app), '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '-q', '--allow-empty', '-m', 'fixture']);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (engines: unknown, ...extra: string[]) => {
    const manifest: Record<string, unknown> = { name: 'fixture' };
    if (engines !== undefined) manifest.engines = engines;
    writeFileSync(path.join(app, 'package.json'), `${JSON.stringify(manifest)}\n`);
    // The script's node must be the one running this test, whose version the expectations use.
    const nodeDir = posix(path.dirname(process.execPath));
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: [posix(stubs), nodeDir, process.env.PATH].join(path.delimiter) };
    for (const key of ['APP_DIR', 'ENV_FILE', 'MONGODB_URI', 'SERVICE_NAME', 'HEALTH_URL']) delete env[key];
    return spawnSync(bash, [posix(preflight), '--app-dir', posix(app), '--service', 'fixture.service', '--skip-health', ...extra], {
      encoding: 'utf8',
      env,
    });
  };

  it('passes a Node that meets the major package.json names, and says so', () => {
    const result = run({ node: `>=${runningMajor}` });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Node: v${process.versions.node} (the release needs ${runningMajor} or newer)`);
    expect(result.stdout).toContain('Preflight completed successfully');
  });

  it('reads a major with a leading zero as a decimal number', () => {
    const result = run({ node: `>=0${runningMajor}` });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`(the release needs ${runningMajor} or newer)`);
  });

  it('only warns about an older Node, or an engines field it cannot read, when told to (a rollback)', () => {
    for (const engines of [{ node: `>=${runningMajor + 1}` }, { node: `^${runningMajor}` }]) {
      const result = run(engines, '--warn-old-node');

      expect(result.status, result.stderr).toBe(0);
      expect(result.stderr).toContain('going on, as this is a rollback');
      expect(result.stdout).toContain(`Node: v${process.versions.node}, npm:`);
      expect(result.stdout).toContain('Preflight completed successfully');
    }
  });

  it('stops on a Node older than the release needs', () => {
    const result = run({ node: `>=${runningMajor + 1}` });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Node v${process.versions.node} is older than this release needs: Node ${runningMajor + 1} or newer`);
    expect(result.stdout).not.toContain('Preflight completed successfully');
  });

  it('stops when package.json names no Node, or not as a lowest major', () => {
    for (const engines of [undefined, {}, { node: `^${runningMajor}` }, { node: `>=${runningMajor}.1` }, { node: `>=${runningMajor} <99` }]) {
      const result = run(engines);

      expect(result.status, JSON.stringify(engines)).toBe(1);
      expect(result.stderr).toContain('package.json must name the oldest Node major it runs on as "engines": {"node": ">=N"}');
    }
  });
});
