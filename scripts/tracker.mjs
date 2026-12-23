#!/usr/bin/env node
// Outreach tracker backed by tracker.json in the project root.
// File shape: { "entries": [ ... ], "jobs": { "SLUG": { "status": "applied", "updatedAt": "..." } } }
// An older file that is a plain array of entries is still read, and is converted on the next write.
// Usage:
//   node scripts/tracker.mjs add --job SLUG --person "Name" --channel email|linkedin [--to ADDRESS_OR_URL]
//   node scripts/tracker.mjs mark --id ID --status sent|replied
//   node scripts/tracker.mjs due --days 5 [--job SLUG]
//   node scripts/tracker.mjs followed-up --id ID
//   node scripts/tracker.mjs list --job SLUG
//   node scripts/tracker.mjs job-status --job SLUG --set applied|interviewing|rejected|offer
//   node scripts/tracker.mjs jobs
// Output is JSON on stdout; errors are one line on stderr with exit code 1.

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = process.env.TRACKER_FILE ? path.resolve(process.env.TRACKER_FILE) : path.join(ROOT, 'tracker.json'); // override for tests
const MAX_FOLLOW_UPS = 2;
const JOB_STATUSES = ['applied', 'interviewing', 'rejected', 'offer'];
const NO_FOLLOW_UP_JOB_STATUSES = new Set(['interviewing', 'rejected', 'offer']);

const USAGE = `Usage:
  node scripts/tracker.mjs add --job SLUG --person "Name" --channel email|linkedin [--to ADDRESS_OR_URL]
  node scripts/tracker.mjs mark --id ID --status sent|replied
  node scripts/tracker.mjs due --days 5 [--job SLUG]
  node scripts/tracker.mjs followed-up --id ID
  node scripts/tracker.mjs list --job SLUG
  node scripts/tracker.mjs job-status --job SLUG --set ${JOB_STATUSES.join('|')}
  node scripts/tracker.mjs jobs`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
      else { out[a.slice(2)] = next; i++; }
    } else out._.push(a);
  }
  return out;
}

const fail = (msg, usage = false) => { console.error(`tracker error: ${msg}${usage ? `\n${USAGE}` : ''}`); process.exit(1); };
const print = (o) => console.log(JSON.stringify(o, null, 2));
const args = parseArgs(process.argv.slice(2));
const str = (k) => (typeof args[k] === 'string' && args[k].trim() ? args[k].trim() : null);
const need = (...keys) => {
  const missing = keys.filter((k) => !str(k));
  if (missing.length) fail(`missing ${missing.map((k) => '--' + k).join(', ')}`, true);
};

// Returns { entries, jobs } whatever the file's format on disk.
function load() {
  if (!existsSync(FILE)) return { entries: [], jobs: {} };
  const text = readFileSync(FILE, 'utf8').trim();
  if (!text) return { entries: [], jobs: {} };
  let data;
  try { data = JSON.parse(text); } catch { fail('tracker.json is not valid JSON; fix or restore it before continuing'); }
  if (Array.isArray(data)) return { entries: data, jobs: {} }; // old format
  if (data && typeof data === 'object') {
    const entries = data.entries ?? [];
    const jobs = data.jobs ?? {};
    if (!Array.isArray(entries) || typeof jobs !== 'object' || Array.isArray(jobs)) fail('tracker.json has an unexpected shape (need { entries: [], jobs: {} })');
    return { ...data, entries, jobs };
  }
  fail('tracker.json has an unexpected shape (need { entries: [], jobs: {} })');
}

// Write to a temp file then rename, so a crash never leaves a half-written tracker.json.
function save(data) {
  const tmp = `${FILE}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmp, FILE);
}

function findEntry(entries, id) {
  const entry = entries.find((e) => e.id === id);
  if (!entry) fail(`no entry with id "${id}"`);
  return entry;
}

const newId = (entries) => {
  let id;
  do id = randomBytes(4).toString('hex'); while (entries.some((e) => e.id === id));
  return id;
};
const now = () => new Date().toISOString();
const jobStatus = (jobs, slug) => jobs[slug]?.status ?? null;

const command = args._[0];
switch (command) {
  case 'add': {
    need('job', 'person', 'channel');
    const channel = str('channel').toLowerCase();
    if (!['email', 'linkedin'].includes(channel)) fail('--channel must be email or linkedin');
    const data = load();
    const entry = {
      id: newId(data.entries),
      job: str('job'),
      person: str('person'),
      channel,
      to: str('to'),
      status: 'drafted',
      createdAt: now(),
      sentAt: null,
      followUps: 0,
    };
    data.entries.push(entry);
    save(data);
    print({ id: entry.id });
    break;
  }
  case 'mark': {
    need('id', 'status');
    const status = str('status').toLowerCase();
    if (!['sent', 'replied'].includes(status)) fail('--status must be sent or replied');
    const data = load();
    const entry = findEntry(data.entries, str('id'));
    entry.status = status;
    if (status === 'sent') entry.sentAt = now();
    if (status === 'replied') entry.repliedAt = now();
    save(data);
    print(entry);
    break;
  }
  case 'due': {
    need('days');
    const days = Number(str('days'));
    if (!Number.isFinite(days) || days < 0) fail('--days must be a number of days, 0 or more');
    const onlyJob = str('job');
    const cutoff = Date.now() - days * 864e5;
    const { entries, jobs } = load();
    const due = entries.filter((e) => (!onlyJob || e.job === onlyJob)
      && e.channel === 'email'
      && e.status === 'sent'
      && e.sentAt && Date.parse(e.sentAt) <= cutoff
      && (e.followUps ?? 0) < MAX_FOLLOW_UPS
      && !NO_FOLLOW_UP_JOB_STATUSES.has(jobStatus(jobs, e.job)));
    print(due);
    break;
  }
  case 'followed-up': {
    need('id');
    const data = load();
    const entry = findEntry(data.entries, str('id'));
    entry.followUps = (entry.followUps ?? 0) + 1;
    entry.sentAt = now();
    save(data);
    print(entry);
    break;
  }
  case 'list': {
    need('job');
    print(load().entries.filter((e) => e.job === str('job')));
    break;
  }
  case 'job-status': {
    need('job', 'set');
    const status = str('set').toLowerCase();
    if (!JOB_STATUSES.includes(status)) fail(`--set must be one of ${JOB_STATUSES.join(', ')}`);
    const data = load();
    data.jobs[str('job')] = { ...data.jobs[str('job')], status, updatedAt: now() };
    save(data);
    print({ job: str('job'), ...data.jobs[str('job')] });
    break;
  }
  case 'jobs': {
    const { entries, jobs } = load();
    const slugs = [...new Set([...Object.keys(jobs), ...entries.map((e) => e.job)])].sort();
    print(slugs.map((slug) => {
      const mine = entries.filter((e) => e.job === slug);
      const count = (s) => mine.filter((e) => e.status === s).length;
      return {
        job: slug,
        status: jobStatus(jobs, slug),
        drafted: count('drafted'),
        sent: count('sent'),
        replied: count('replied'),
      };
    }));
    break;
  }
  default:
    fail(command ? `unknown command "${command}"` : 'no command given', true);
}
