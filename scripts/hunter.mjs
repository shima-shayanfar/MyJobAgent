#!/usr/bin/env node
// Hunter.io helper. Optional: if HUNTER_API_KEY is empty, prints {"enabled": false} and exits 0.
// Usage:
//   node scripts/hunter.mjs domain --domain razorpay.com [--out jobs/SLUG/hunter.json]
//   node scripts/hunter.mjs find   --domain razorpay.com --first Rahul --last Sharma
//   node scripts/hunter.mjs verify --email rahul.sharma@razorpay.com
// Results go to stdout as JSON. Errors are one line on stderr (exit code 1). The key is never printed.

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no env file: rely on process env */ }

const TIMEOUT_MS = 30000;
const print = (o) => console.log(JSON.stringify(o, null, 2));
const fail = (msg) => { console.error(`hunter error: ${msg}`); process.exit(1); };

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

const USAGE = `Usage:
  node scripts/hunter.mjs domain --domain razorpay.com [--out jobs/SLUG/hunter.json]
  node scripts/hunter.mjs find --domain razorpay.com --first Rahul --last Sharma
  node scripts/hunter.mjs verify --email rahul.sharma@razorpay.com`;

const args = parseArgs(process.argv.slice(2));
const command = args._[0];
const str = (k) => (typeof args[k] === 'string' && args[k].trim() ? args[k].trim() : null);

const required = { domain: ['domain'], find: ['domain', 'first', 'last'], verify: ['email'] }[command];
if (!required) { console.error(USAGE); process.exit(1); }
const missing = required.filter((k) => !str(k));
if (missing.length) { console.error(`Missing ${missing.map((k) => '--' + k).join(', ')}\n${USAGE}`); process.exit(1); }

const domain = str('domain')?.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
const outPath = str('out') ? path.resolve(process.cwd(), str('out')) : null;

// Cached domain result: no key or credits needed.
if (command === 'domain' && outPath && existsSync(outPath)) {
  try { print(JSON.parse(readFileSync(outPath, 'utf8'))); process.exit(0); }
  catch { fail(`--out file exists but is not valid JSON: ${str('out')}`); }
}

const key = process.env.HUNTER_API_KEY?.trim();
if (!key) { console.log(JSON.stringify({ enabled: false })); process.exit(0); }

// ---------- API ----------
// Error messages never include the request URL, because the key is in its query string.
async function hunter(endpoint, params) {
  const qs = new URLSearchParams({ ...params, api_key: key });
  let res;
  try {
    res = await fetch(`https://api.hunter.io/v2/${endpoint}?${qs}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    fail(e.name === 'TimeoutError' ? `${endpoint} timed out after ${TIMEOUT_MS / 1000}s` : `network error calling ${endpoint} (${e.message})`);
  }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (res.ok && body?.data) return body.data;

  const err = body?.errors?.[0] ?? {};
  const id = String(err.id || '');
  const details = String(err.details || body?.message || '').replace(/\s+/g, ' ').slice(0, 200);
  const all = `${id} ${details}`;
  if (/usage_exceeded|credits?|exceeded|quota/i.test(all) || res.status === 402) {
    fail(`out of Hunter credits for this month (HTTP ${res.status}${details ? `: ${details}` : ''})`);
  }
  if (res.status === 429) fail(`rate limited by Hunter, try again shortly (HTTP 429${details ? `: ${details}` : ''})`);
  if (res.status === 401 || /authentication|api key/i.test(all)) fail(`Hunter rejected the API key (HTTP ${res.status})`);
  if (res.status === 451) fail(`Hunter refused this request for legal reasons (HTTP 451${details ? `: ${details}` : ''})`);
  fail(`${endpoint} failed (HTTP ${res.status}${id ? ` ${id}` : ''}${details ? `: ${details}` : ''})`);
}

// ---------- commands ----------
if (command === 'domain') {
  const d = await hunter('domain-search', { domain, department: 'it', limit: '10' });
  const result = {
    organization: d.organization ?? null,
    pattern: d.pattern ?? null,
    acceptAll: typeof d.accept_all === 'boolean' ? d.accept_all : null,
    people: (d.emails ?? []).map((e) => ({
      firstName: e.first_name ?? null,
      lastName: e.last_name ?? null,
      position: e.position ?? null,
      email: e.value ?? null,
      confidence: e.confidence ?? null,
      linkedin: e.linkedin ?? null,
    })),
  };
  if (outPath) {
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n');
  }
  print(result);
} else if (command === 'find') {
  const d = await hunter('email-finder', { domain, first_name: str('first'), last_name: str('last') });
  print({ email: d.email ?? null, score: d.score ?? null });
} else if (command === 'verify') {
  const d = await hunter('email-verifier', { email: str('email') });
  print({ email: d.email ?? str('email'), status: d.status ?? d.result ?? null, score: d.score ?? null });
}
