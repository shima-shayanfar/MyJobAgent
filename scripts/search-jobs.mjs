#!/usr/bin/env node
// Search jobs via JSearch (RapidAPI) and SerpApi Google Jobs, merge and de-duplicate.
// Usage: node scripts/search-jobs.mjs --query "frontend developer" --location "Toronto" [--days 14] [--province "Ontario"] [--country ca]
// Prints a JSON array to stdout. Warnings and a one-line summary go to stderr. Keys are never printed.

import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no env file: rely on process env */ }

const TIMEOUT_MS = 20000;
const MAX_PAGES = 2;

// ---------- args ----------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[key] = true;
      else { out[key] = next; i++; }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const query = typeof args.query === 'string' ? args.query.trim() : '';
const location = typeof args.location === 'string' ? args.location.trim() : '';
const days = args.days !== undefined ? Number(args.days) : null;

if (!query || !location || (days !== null && (!Number.isFinite(days) || days <= 0))) {
  console.error('Usage: node scripts/search-jobs.mjs --query "frontend developer" --location "Toronto" [--days 14] [--province "Ontario"] [--country ca]');
  process.exit(1);
}

const warn = (msg) => console.error(`warning: ${msg}`);

// Optional --country: two-letter code (default 'ca'). Non-Canada countries pass --location through as-is to SerpApi.
const COUNTRY = typeof args.country === 'string' ? args.country.trim().toLowerCase() : 'ca';

// ---------- city -> province (for SerpApi location strings) ----------
const CITY_PROVINCE = {
  toronto: 'Ontario', ottawa: 'Ontario', mississauga: 'Ontario', brampton: 'Ontario', markham: 'Ontario', vaughan: 'Ontario',
  'richmond hill': 'Ontario', oakville: 'Ontario', burlington: 'Ontario', hamilton: 'Ontario', waterloo: 'Ontario', kitchener: 'Ontario',
  cambridge: 'Ontario', guelph: 'Ontario', london: 'Ontario', windsor: 'Ontario', kingston: 'Ontario', oshawa: 'Ontario', barrie: 'Ontario',
  'st. catharines': 'Ontario', sudbury: 'Ontario',
  montreal: 'Quebec', 'montréal': 'Quebec', 'quebec city': 'Quebec', 'québec': 'Quebec', laval: 'Quebec', gatineau: 'Quebec', sherbrooke: 'Quebec', longueuil: 'Quebec',
  vancouver: 'British Columbia', burnaby: 'British Columbia', surrey: 'British Columbia', richmond: 'British Columbia', victoria: 'British Columbia',
  kelowna: 'British Columbia', coquitlam: 'British Columbia', 'north vancouver': 'British Columbia', abbotsford: 'British Columbia',
  calgary: 'Alberta', edmonton: 'Alberta', 'red deer': 'Alberta', lethbridge: 'Alberta',
  winnipeg: 'Manitoba', regina: 'Saskatchewan', saskatoon: 'Saskatchewan',
  halifax: 'Nova Scotia', dartmouth: 'Nova Scotia', moncton: 'New Brunswick', fredericton: 'New Brunswick', 'saint john': 'New Brunswick',
  "st. john's": 'Newfoundland and Labrador', charlottetown: 'Prince Edward Island',
  whitehorse: 'Yukon', yellowknife: 'Northwest Territories', iqaluit: 'Nunavut',
};

function serpLocation(city) {
  if (COUNTRY !== 'ca') return city;
  if (/canada/i.test(city)) return city;
  const given = typeof args.province === 'string' ? args.province : typeof args.state === 'string' ? args.state : null;
  const province = given ?? CITY_PROVINCE[city.toLowerCase()];
  return province && province.toLowerCase() !== city.toLowerCase() ? `${city}, ${province}, Canada` : `${city}, Canada`;
}

// ---------- helpers ----------
class ApiError extends Error {}

async function getJson(url, options = {}) {
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw new ApiError(e.name === 'TimeoutError' ? 'request timed out' : `network error (${e.message})`);
  }
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, ok: res.ok, body, text };
}

// Error text must never contain the request URL (SerpApi keys live in the query string).
function describeHttpError(status, body, text) {
  const msg = (body && (body.message || body.error)) || text || '';
  const short = String(msg).replace(/\s+/g, ' ').slice(0, 160);
  return `HTTP ${status}${short ? `: ${short}` : ''}`;
}

const isQuotaMessage = (s) => /quota|run out of searches|exceeded|rate limit|too many requests|plan/i.test(String(s || ''));

function stripTracking(link) {
  if (!link) return null;
  try {
    const u = new URL(link);
    for (const k of [...u.searchParams.keys()]) if (/^utm_/i.test(k)) u.searchParams.delete(k);
    return u.toString();
  } catch { return link; }
}

function relativeToIso(s) {
  if (!s) return null;
  const str = String(s).toLowerCase();
  const now = Date.now();
  if (/just now|today|hour|minute/.test(str)) return new Date(now).toISOString();
  if (/yesterday/.test(str)) return new Date(now - 864e5).toISOString();
  const m = str.match(/(\d+)\+?\s*(day|week|month|year)/);
  if (!m) return null;
  const mult = { day: 1, week: 7, month: 30, year: 365 }[m[2]];
  return new Date(now - Number(m[1]) * mult * 864e5).toISOString();
}

function formatSalary(min, max, currency, period) {
  if (min == null && max == null) return null;
  const n = (v) => Number(v).toLocaleString('en-CA');
  const range = min != null && max != null && min !== max ? `${n(min)}–${n(max)}` : n(min ?? max);
  return `${currency ? currency + ' ' : ''}${range}${period ? '/' + String(period).toLowerCase() : ''}`;
}

// ---------- JSearch ----------
async function searchJSearch() {
  const key = process.env.JSEARCH_RAPIDAPI_KEY;
  if (!key) throw new ApiError('no JSEARCH_RAPIDAPI_KEY set');
  const headers = { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': 'jsearch.p.rapidapi.com' };
  const jobs = [];
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ query: `${query} in ${location}`, country: COUNTRY, date_posted: 'month' });
    if (cursor) params.set('cursor', cursor);
    const { status, ok, body, text } = await getJson(`https://jsearch.p.rapidapi.com/search-v2?${params}`, { headers });
    if (!ok) {
      const detail = describeHttpError(status, body, text);
      if (page > 0) { warn(`jsearch page ${page + 1} failed (${detail}); keeping page 1`); break; }
      if (status === 429 || isQuotaMessage(detail)) throw new ApiError(`monthly quota or rate limit reached (${detail})`);
      if (status === 401 || status === 403) throw new ApiError(`key rejected (${detail})`);
      throw new ApiError(detail);
    }
    const data = body?.data ?? {};
    const list = Array.isArray(data.jobs) ? data.jobs : Array.isArray(data) ? data : [];
    jobs.push(...list);
    cursor = data.cursor ?? body?.cursor ?? null;
    if (!cursor || list.length === 0) break;
  }
  return jobs.map((j) => ({
    title: j.job_title ?? null,
    company: j.employer_name ?? null,
    location: j.job_location || [j.job_city, j.job_state, j.job_country].filter(Boolean).join(', ') || null,
    remote: typeof j.job_is_remote === 'boolean' ? j.job_is_remote : null,
    salary: formatSalary(j.job_min_salary, j.job_max_salary, j.job_salary_currency, j.job_salary_period) ?? (j.job_salary || null),
    postedAt: j.job_posted_at_datetime_utc
      || (j.job_posted_at_timestamp ? new Date(j.job_posted_at_timestamp * 1000).toISOString() : null)
      || relativeToIso(j.job_posted_at),
    url: stripTracking(j.job_apply_link),
    source: j.job_publisher ?? null,
    api: 'jsearch',
    companyWebsite: j.employer_website ?? null,
    description: j.job_description ?? null,
  }));
}

// ---------- SerpApi Google Jobs ----------
async function searchSerpApi() {
  const key = process.env.SERPAPI_KEY;
  if (!key) throw new ApiError('no SERPAPI_KEY set');
  const jobs = [];
  let token = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({ engine: 'google_jobs', q: query, location: serpLocation(location), gl: COUNTRY, hl: 'en' });
    if (token) params.set('next_page_token', token);
    params.set('api_key', key);
    const { status, ok, body, text } = await getJson(`https://serpapi.com/search.json?${params}`);
    const apiErr = body?.error;
    // "hasn't returned any results" is an empty result, not a failure.
    if (apiErr && /hasn't returned any results|no results/i.test(apiErr)) break;
    if (!ok || apiErr) {
      const detail = describeHttpError(status, body, text);
      if (page > 0) { warn(`serpapi page ${page + 1} failed (${detail}); keeping page 1`); break; }
      if (status === 429 || isQuotaMessage(detail)) throw new ApiError(`monthly quota reached (${detail})`);
      if (status === 401 || status === 403 || /invalid api key/i.test(detail)) throw new ApiError(`key rejected (${detail})`);
      throw new ApiError(detail);
    }
    const list = Array.isArray(body?.jobs_results) ? body.jobs_results : [];
    jobs.push(...list);
    token = body?.serpapi_pagination?.next_page_token ?? null;
    if (!token || list.length === 0) break;
  }
  return jobs.map((j) => {
    const ext = j.detected_extensions ?? {};
    const exts = Array.isArray(j.extensions) ? j.extensions : [];
    const remote = ext.work_from_home === true || /remote|work from home/i.test(`${j.location ?? ''} ${exts.join(' ')}`) ? true : null;
    return {
      title: j.title ?? null,
      company: j.company_name ?? null,
      location: j.location ?? null,
      remote,
      salary: ext.salary ?? null,
      postedAt: relativeToIso(ext.posted_at),
      url: stripTracking(j.apply_options?.[0]?.link ?? j.share_link ?? null),
      source: j.via ? String(j.via).replace(/^via\s+/i, '') : null,
      api: 'serpapi',
      companyWebsite: null,
      description: j.description ?? null,
    };
  });
}

// ---------- merge / dedupe ----------
const COMPANY_NOISE = /\b(private|pvt|limited|ltd|inc|llc|llp|corp|corporation|co|company|technologies|technology|tech|solutions|services|software|canada|labs)\b\.?/g;
const normCompany = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(COMPANY_NOISE, ' ').replace(/\s+/g, ' ').trim();
const TITLE_NOISE = new Set(['the', 'a', 'an', 'and', 'of', 'for', 'in', 'at', 'to', 'with', 'job', 'opening', 'hiring', 'urgent', 'immediate', 'joiner', 'joiners', 'remote', 'hybrid', 'onsite']);
const titleTokens = (s) => new Set(String(s || '').toLowerCase().replace(/\bsr\b\.?/g, 'senior').replace(/\bjr\b\.?/g, 'junior')
  .replace(/[^a-z0-9+# ]/g, ' ').split(/\s+/).filter((t) => t && !TITLE_NOISE.has(t)));

function similarTitle(a, b) {
  const A = titleTokens(a), B = titleTokens(b);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const jaccard = inter / (A.size + B.size - inter);
  const containment = inter / Math.min(A.size, B.size);
  return jaccard >= 0.6 || (containment === 1 && Math.abs(A.size - B.size) <= 2);
}

const FIELDS = ['title', 'company', 'location', 'remote', 'salary', 'postedAt', 'url', 'source', 'companyWebsite', 'description'];
const detailScore = (j) => FIELDS.reduce((n, f) => n + (j[f] != null && j[f] !== '' ? 1 : 0), 0) + (j.description ? Math.min(j.description.length / 2000, 1) : 0);

function merge(lists) {
  const out = [];
  let duplicates = 0;
  for (const job of lists.flat()) {
    const c = normCompany(job.company);
    const match = c ? out.find((o) => normCompany(o.company) === c && similarTitle(o.title, job.title)) : null;
    if (!match) { out.push({ ...job }); continue; }
    duplicates++;
    const [keep, other] = detailScore(job) > detailScore(match) ? [job, match] : [match, job];
    const merged = { ...keep };
    for (const f of FIELDS) if (merged[f] == null || merged[f] === '') merged[f] = other[f];
    merged.api = keep.api === other.api ? keep.api : 'both';
    Object.assign(match, merged);
  }
  return { jobs: out, duplicates };
}

// ---------- main ----------
const [jsRes, spRes] = await Promise.allSettled([searchJSearch(), searchSerpApi()]);
const lists = [];
const counts = {};
for (const [name, r] of [['jsearch', jsRes], ['serpapi', spRes]]) {
  if (r.status === 'fulfilled') { lists.push(r.value); counts[name] = r.value.length; }
  else { counts[name] = 'failed'; warn(`${name} skipped: ${r.reason instanceof ApiError ? r.reason.message : 'unexpected error'}`); }
}

if (lists.length === 0) {
  warn('both job APIs failed; returning an empty list');
  console.log('[]');
  process.exit(0);
}

let { jobs, duplicates } = merge(lists);
let tooOld = 0;
if (days !== null) {
  const cutoff = Date.now() - days * 864e5;
  const before = jobs.length;
  jobs = jobs.filter((j) => !j.postedAt || Date.parse(j.postedAt) >= cutoff);
  tooOld = before - jobs.length;
}

jobs.sort((a, b) => (Date.parse(b.postedAt) || 0) - (Date.parse(a.postedAt) || 0));
const output = jobs.map(({ description, ...rest }) => rest);
console.error(`summary: jsearch=${counts.jsearch} serpapi=${counts.serpapi} duplicates=${duplicates}${days !== null ? ` older_than_${days}d=${tooOld}` : ''} returned=${output.length}`);
console.log(JSON.stringify(output, null, 2));
