import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const repoRoot = path.resolve(__dirname, '../..');
const script = path.join(repoRoot, 'scripts/ci/audit-check.mjs');

// CI runs these tests inside a job that has a summary page (GITHUB_STEP_SUMMARY). A check started here
// must not write its made-up verdict onto it, so each one gets an environment without it.
function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env };
  delete environment.GITHUB_STEP_SUMMARY;
  return { ...environment, ...extra };
}

// The file runs as if inside such a job, and fails if anything was written onto its summary.
const jobDir = mkdtempSync(path.join(tmpdir(), 'audit-job-'));
const jobSummary = path.join(jobDir, 'summary.md');
const savedSummary = process.env.GITHUB_STEP_SUMMARY;

beforeAll(() => {
  writeFileSync(jobSummary, '');
  process.env.GITHUB_STEP_SUMMARY = jobSummary;
});

afterAll(() => {
  if (savedSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY;
  else process.env.GITHUB_STEP_SUMMARY = savedSummary;
  const written = readFileSync(jobSummary, 'utf8');
  rmSync(jobDir, { recursive: true, force: true });
  expect(written, 'a check started by a test wrote onto the job summary').toBe('');
});

// The shape of `npm audit --json`: every vulnerable package, with the advisories that make it so.
function report(...advisories: Array<{ id: string; name: string; severity: string; parent?: string }>) {
  const vulnerabilities: Record<string, { name: string; severity: string; via: unknown[] }> = {};
  for (const advisory of advisories) {
    const via = { source: 1, name: advisory.name, title: `${advisory.name} problem`, url: `https://github.com/advisories/${advisory.id}`, severity: advisory.severity, range: '<9' };
    vulnerabilities[advisory.name] ??= { name: advisory.name, severity: advisory.severity, via: [] };
    vulnerabilities[advisory.name].via.push(via);
    // A package that is vulnerable only through a dependency names it as a string.
    if (advisory.parent) vulnerabilities[advisory.parent] = { name: advisory.parent, severity: advisory.severity, via: [advisory.name] };
  }
  return { auditReportVersion: 2, vulnerabilities, metadata: {} };
}

const HIGH = { id: 'GHSA-mrhx-c7xc-m3w5', name: 'zod', severity: 'high' };
const CRITICAL = { id: 'GHSA-ghv9-86vm-4v8m', name: 'cross-spawn', severity: 'critical' };
const MODERATE = { id: 'GHSA-g3hv-75wg-m249', name: 'minimatch', severity: 'moderate', parent: 'glob' };
const allow = (id: string, until = '2027-01-31', extra: Record<string, unknown> = {}) =>
  ({ id, package: 'zod', reason: 'needs a major upgrade', until, ...extra });

// Each check is a Node process of its own, and one test starts eight of them: on a busy machine that
// can take longer than the usual five seconds.
describe('the dependency audit check', { timeout: 30_000 }, () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'audit-check-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function check(audit: unknown, advisories: unknown[], env: Record<string, string> = {}) {
    writeFileSync(path.join(dir, 'audit.json'), typeof audit === 'string' ? audit : JSON.stringify(audit));
    writeFileSync(path.join(dir, 'allow.json'), JSON.stringify({ advisories }));
    return spawnSync(process.execPath, [script, '--input', path.join(dir, 'audit.json'), '--allowlist', path.join(dir, 'allow.json'), '--today', '2026-12-04'], {
      encoding: 'utf8',
      env: childEnv(env),
    });
  }

  it('passes when nothing is high or critical, and still lists the rest', () => {
    const result = check(report(MODERATE), []);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('moderate minimatch        GHSA-g3hv-75wg-m249  listed only');
    expect(result.stdout).toContain('No high or critical advisory outside the allowlist.');
  });

  it('fails on a high or critical advisory that the allowlist does not name, and names it', () => {
    const result = check(report(HIGH, CRITICAL, MODERATE), []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('2 advisories need action');
    expect(result.stderr).toContain('- critical cross-spawn GHSA-ghv9-86vm-4v8m: cross-spawn problem');
    expect(result.stderr).toContain('- high zod GHSA-mrhx-c7xc-m3w5: zod problem');
    expect(result.stderr).not.toContain('minimatch');
  });

  it('passes an allowed advisory until its date, with the reason', () => {
    const result = check(report(HIGH), [allow(HIGH.id, '2026-12-04')]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('GHSA-mrhx-c7xc-m3w5  allowed until 2026-12-04: needs a major upgrade');
  });

  it('fails once the date of an allowed advisory has passed', () => {
    const result = check(report(HIGH), [allow(HIGH.id, '2026-12-03')]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GHSA-mrhx-c7xc-m3w5 (zod) was allowed until 2026-12-03: look at it again');
  });

  it('says when an allowed advisory is no longer reported, without failing', () => {
    const result = check(report(MODERATE), [allow(HIGH.id)]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('No longer reported, remove it from the allowlist: GHSA-mrhx-c7xc-m3w5 (zod)');
  });

  it('counts an advisory once, however many packages it reaches', () => {
    const audit = report(HIGH);
    audit.vulnerabilities.other = { name: 'other', severity: 'high', via: [audit.vulnerabilities.zod.via[0]] };

    const result = check(audit, []);

    expect(result.stdout).toContain('Production dependencies: 1 advisory (1 high or critical).');
    expect(result.stderr).toContain('1 advisory needs action');
  });

  it('writes a table to the GitHub job summary', () => {
    const summary = path.join(dir, 'summary.md');

    const result = check(report(HIGH, MODERATE), [allow(HIGH.id)], { GITHUB_STEP_SUMMARY: summary });

    expect(result.status, result.stderr).toBe(0);
    const text = readFileSync(summary, 'utf8');
    expect(text).toContain('**Passed.**');
    expect(text).toContain('| high | zod | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) | allowed until 2027-01-31: needs a major upgrade |');
  });

  it('stops with exit 2 when the audit did not run', () => {
    const notJson = check('npm error network request failed', []);
    expect(notJson.status).toBe(2);
    expect(notJson.stderr).toContain('cannot read the audit report');

    const failed = check({ error: { code: 'ENOAUDIT', summary: 'Your configured registry does not support audit requests.' } }, []);
    expect(failed.status).toBe(2);
    expect(failed.stderr).toContain('npm audit failed: Your configured registry does not support audit requests.');

    // What npm 10 prints when the registry cannot be reached: the reason is in "message" only.
    const unreachable = check({
      message: 'request to http://127.0.0.1:1/-/npm/v1/security/audits/quick failed, reason: connect ECONNREFUSED 127.0.0.1:1',
      error: { summary: '', detail: '' },
    }, []);
    expect(unreachable.status).toBe(2);
    expect(unreachable.stderr).toContain('npm audit failed: request to http://127.0.0.1:1/-/npm/v1/security/audits/quick failed, reason: connect ECONNREFUSED');
  });

  it('stops with exit 2 on a report it cannot read, rather than passing it', () => {
    const advisory = report(HIGH).vulnerabilities.zod.via[0] as Record<string, unknown>;
    const withAdvisory = (via: unknown) => ({ auditReportVersion: 2, vulnerabilities: { zod: { name: 'zod', severity: 'high', via: [via] } }, metadata: {} });
    const cases: Array<[unknown, string]> = [
      [null, 'the audit report is not an object'],
      [[], 'the audit report is not an object'],
      [{ auditReportVersion: 2, metadata: {} }, 'no vulnerabilities object'],
      [{ auditReportVersion: 2, vulnerabilities: { zod: { name: 'zod' } } }, 'no "via" list for zod'],
      [withAdvisory({ ...advisory, url: undefined }), 'an advisory it cannot read, under zod'],
      [withAdvisory({ ...advisory, severity: undefined }), 'an advisory it cannot read, under zod'],
      [withAdvisory({ ...advisory, severity: 'severe' }), 'an advisory it cannot read, under zod'],
      [withAdvisory(null), 'an advisory it cannot read, under zod'],
    ];
    for (const [audit, message] of cases) {
      const result = check(audit, []);
      expect(result.status, JSON.stringify(audit)).toBe(2);
      expect(result.stderr, JSON.stringify(audit)).toContain(message);
    }
  });

  it('refuses an allowlist entry without an advisory id, a reason or a date, or listed twice', () => {
    for (const entry of [allow('CVE-2026-1'), allow(HIGH.id, '2027-01-31', { reason: ' ' }), allow(HIGH.id, 'soon')]) {
      const result = check(report(HIGH), [entry]);
      expect(result.status, JSON.stringify(entry)).toBe(2);
    }
    const twice = check(report(HIGH), [allow(HIGH.id), allow(HIGH.id)]);
    expect(twice.status).toBe(2);
    expect(twice.stderr).toContain('listed twice');
  });
});

// On Windows npm is a .cmd file, which a shell stub cannot stand in for.
describe.runIf(process.platform !== 'win32')('the audit the check runs itself', () => {
  it('asks npm about the production dependencies only, online, as JSON', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'audit-npm-'));
    try {
      writeFileSync(path.join(dir, 'npm'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\necho '{"auditReportVersion":2,"vulnerabilities":{},"metadata":{}}'\nexit 1\n`);
      chmodSync(path.join(dir, 'npm'), 0o755);

      const result = spawnSync(process.execPath, [script, '--today', '2026-12-04'], {
        encoding: 'utf8',
        env: childEnv({ PATH: `${dir}${path.delimiter}${process.env.PATH}` }),
      });

      expect(result.status, result.stderr).toBe(0);
      expect(readFileSync(path.join(dir, 'args'), 'utf8').trim().split('\n')).toEqual(['audit', '--omit=dev', '--offline=false', '--json']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the audit workflow', () => {
  const workflow = readFileSync(path.join(repoRoot, '.github/workflows/audit.yml'), 'utf8');

  it('runs the check weekly, by hand and when the lockfile changes, with read access only', () => {
    expect(workflow).toMatch(/^\s+schedule:\n\s+- cron: '[^']+'$/m);
    expect(workflow).toMatch(/^\s+workflow_dispatch:$/m);
    expect(workflow).toMatch(/^\s+pull_request:\n\s+paths:\n(\s+- .+\n)*\s+- package-lock\.json$/m);
    expect(workflow).toMatch(/^permissions:\n\s+contents: read$/m);
    expect(workflow).toMatch(/^\s+run: node scripts\/ci\/audit-check\.mjs$/m);
  });
});

describe('the allowlist in the repository', () => {
  const file = path.join(repoRoot, '.github/audit-allowlist.json');

  it('is one the check accepts, each entry with a reason and a date', () => {
    const allowlist = JSON.parse(readFileSync(file, 'utf8'));
    const empty = path.join(tmpdir(), `audit-empty-${process.pid}.json`);
    writeFileSync(empty, JSON.stringify({ auditReportVersion: 2, vulnerabilities: {}, metadata: {} }));
    try {
      const result = spawnSync(process.execPath, [script, '--input', empty, '--today', '2026-12-04'], { encoding: 'utf8', env: childEnv() });
      expect(result.status, result.stderr).toBe(0);
    } finally {
      rmSync(empty, { force: true });
    }
    for (const entry of allowlist.advisories) {
      expect(entry.reason.length, entry.id).toBeGreaterThan(10);
      expect(Date.parse(entry.until), entry.id).not.toBeNaN();
    }
  });
});
