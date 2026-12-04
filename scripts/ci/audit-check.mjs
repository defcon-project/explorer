#!/usr/bin/env node
// The weekly dependency audit (.github/workflows/audit.yml). It fails on a high or critical advisory
// in the production dependencies unless .github/audit-allowlist.json lists it, with the reason it
// cannot be fixed yet and the date to look at it again. Moderate and low advisories are listed only.
//
// Usage: node scripts/ci/audit-check.mjs [--input FILE] [--allowlist FILE] [--today YYYY-MM-DD]
// Without --input it runs `npm audit --omit=dev --json` on the lockfile. Exit 0 pass, 1 fail,
// 2 when the audit did not run or a file cannot be read.

import { spawnSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BLOCKING = new Set(['high', 'critical']);
const RANK = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function stop(message) {
  console.error(`audit-check: ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const options = {
    allowlist: resolve(repositoryRoot, '.github/audit-allowlist.json'),
    today: new Date().toISOString().slice(0, 10),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const name = argv[i];
    if (!['--input', '--allowlist', '--today'].includes(name)) stop(`unknown argument: ${name}`);
    if (argv[i + 1] === undefined) stop(`${name} needs a value`);
    options[name.slice(2)] = argv[(i += 1)];
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(options.today)) stop(`--today must be YYYY-MM-DD: ${options.today}`);
  return options;
}

function readJson(file, what) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    return stop(`cannot read ${what} ${file}: ${error.message}`);
  }
}

function auditReport(input) {
  if (input) return readJson(input, 'the audit report');
  // npm audit exits 1 when it finds anything, so the exit code says nothing; the report does.
  // Offline, npm gives an empty report that looks clean, so an offline setting is overridden.
  const result = spawnSync('npm', ['audit', '--omit=dev', '--offline=false', '--json'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    shell: process.platform === 'win32',
  });
  try {
    return JSON.parse(result.stdout);
  } catch {
    return stop(`npm audit gave no report (exit ${result.status}): ${(result.stderr || '').trim().slice(0, 500)}`);
  }
}

// One entry per advisory, wherever it shows up in the tree. Anything the check cannot read stops it
// with exit 2: a report it half understands must not pass.
function advisories(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) stop('the audit report is not an object');
  if (report.error) {
    // npm puts the reason in "message" and often leaves the error fields empty.
    const reason = report.message || report.error.summary || report.error.detail || report.error.code || 'no reason given';
    stop(`npm audit failed: ${reason}`);
  }
  if (!report.vulnerabilities || typeof report.vulnerabilities !== 'object') stop('the audit report lists no vulnerabilities object');
  const found = new Map();
  for (const [name, entry] of Object.entries(report.vulnerabilities)) {
    if (!entry || !Array.isArray(entry.via)) stop(`the audit report has no "via" list for ${name}`);
    for (const via of entry.via) {
      // A string names another vulnerable package; its own entry carries the advisory.
      if (typeof via === 'string') continue;
      if (!via || typeof via.url !== 'string' || typeof via.name !== 'string'
        || typeof via.severity !== 'string' || !Object.hasOwn(RANK, via.severity)) {
        stop(`the audit report has an advisory it cannot read, under ${name}: ${JSON.stringify(via).slice(0, 300)}`);
      }
      const id = via.url.split('/').pop();
      if (!found.has(id)) {
        found.set(id, { id, package: via.name, severity: via.severity, title: via.title, range: via.range });
      }
    }
  }
  return [...found.values()].sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.package.localeCompare(b.package));
}

function allowedEntries(allowlist, file) {
  if (!Array.isArray(allowlist.advisories)) stop(`${file} needs an "advisories" list`);
  const entries = new Map();
  for (const entry of allowlist.advisories) {
    const where = `${file}: ${JSON.stringify(entry)}`;
    if (typeof entry?.id !== 'string' || !/^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/.test(entry.id)) stop(`${where}: "id" must be a GHSA identifier`);
    if (typeof entry.package !== 'string' || entry.package.trim() === '') stop(`${where}: "package" is required`);
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') stop(`${where}: "reason" is required`);
    if (typeof entry.until !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entry.until)) stop(`${where}: "until" must be YYYY-MM-DD`);
    if (entries.has(entry.id)) stop(`${where}: listed twice`);
    entries.set(entry.id, entry);
  }
  return entries;
}

const options = parseArgs(process.argv.slice(2));
const allowed = allowedEntries(readJson(options.allowlist, 'the allowlist'), options.allowlist);
const found = advisories(auditReport(options.input));

const failures = [];
const rows = found.map((advisory) => {
  const entry = allowed.get(advisory.id);
  let verdict = 'listed only';
  if (BLOCKING.has(advisory.severity)) {
    if (!entry) {
      verdict = 'FAIL: not on the allowlist';
      failures.push(`${advisory.severity} ${advisory.package} ${advisory.id}: ${advisory.title}`);
    } else if (entry.until < options.today) {
      verdict = `FAIL: allowed until ${entry.until}`;
      failures.push(`${advisory.id} (${advisory.package}) was allowed until ${entry.until}: look at it again (${entry.reason})`);
    } else {
      verdict = `allowed until ${entry.until}: ${entry.reason}`;
    }
  }
  return { ...advisory, verdict };
});
const gone = [...allowed.values()].filter((entry) => !found.some((advisory) => advisory.id === entry.id));

const lines = rows.map((row) => `${row.severity.padEnd(8)} ${row.package.padEnd(16)} ${row.id}  ${row.verdict}`);
console.log(`Production dependencies: ${count(found.length, 'advisory', 'advisories')} (${rows.filter((row) => BLOCKING.has(row.severity)).length} high or critical).`);
for (const line of lines) console.log(line);
for (const entry of gone) console.log(`No longer reported, remove it from the allowlist: ${entry.id} (${entry.package})`);

if (process.env.GITHUB_STEP_SUMMARY) {
  const cell = (text) => String(text).replace(/\|/g, '\\|');
  const summary = [
    '## Dependency audit (production)',
    '',
    failures.length ? `**Failed:** ${count(failures.length, 'advisory needs', 'advisories need')} action.` : '**Passed.**',
    '',
    '| Severity | Package | Advisory | Verdict |',
    '|---|---|---|---|',
    ...rows.map((row) => `| ${row.severity} | ${cell(row.package)} | [${row.id}](https://github.com/advisories/${row.id}) | ${cell(row.verdict)} |`),
    ...gone.map((entry) => `| – | ${cell(entry.package)} | ${entry.id} | no longer reported: remove it from the allowlist |`),
    '',
  ];
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.join('\n')}\n`);
}

if (failures.length) {
  console.error(`\n${count(failures.length, 'advisory needs', 'advisories need')} action:`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log('\nNo high or critical advisory outside the allowlist.');
