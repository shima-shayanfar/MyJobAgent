#!/usr/bin/env node
// Read public company job boards (Greenhouse, Lever, Ashby). No key needed.
// Usage:
//   node scripts/check-posting.mjs --url "https://jobs.lever.co/acme/1234..."
//   node scripts/check-posting.mjs --company "Razorpay" --title "Frontend Engineer"
// Prints JSON: { found, board, url, title, company, location, description }

const TIMEOUT_MS = 45000; // some boards return several MB of JSON
const MIN_TITLE_SCORE = 0.5;

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) out[a.slice(2)] = true;
      else { out[a.slice(2)] = next; i++; }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const print = (o) => console.log(JSON.stringify(o, null, 2));
const notFound = (extra = {}) => ({ found: false, board: null, url: null, title: null, company: null, location: null, description: null, ...extra });

// ---------- helpers ----------
async function getJson(url, attempt = 1) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } });
    if (!res.ok) return { status: res.status, body: null };
    return { status: res.status, body: await res.json() };
  } catch (e) {
    if (attempt < 2 && e.name !== 'SyntaxError') return getJson(url, attempt + 1); // one retry on network errors/timeouts
    return { status: 0, body: null, error: e.name === 'TimeoutError' ? 'timeout' : e.message };
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}
function htmlToText(html) {
  if (!html) return null;
  let s = decodeEntities(html); // Greenhouse double-encodes its HTML
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<\/(p|div|h[1-6]|ul|ol|li)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(s).replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
}

const titleTokens = (s) => String(s || '').toLowerCase().replace(/\bsr\b\.?/g, 'senior').replace(/\bjr\b\.?/g, 'junior')
  .replace(/[^a-z0-9+# ]/g, ' ').split(/\s+/).filter((t) => t && !['the', 'a', 'an', 'and', 'of', 'for', '-'].includes(t));
function titleScore(wanted, actual) {
  const A = new Set(titleTokens(wanted)), B = new Set(titleTokens(actual));
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  const recall = inter / A.size;            // how much of what was asked is present
  const jaccard = inter / (A.size + B.size - inter);
  return 0.7 * recall + 0.3 * jaccard;
}

const prettySlug = (slug) => slug.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

// ---------- board adapters: each returns normalized jobs or null if the board doesn't exist ----------
const boards = {
  async greenhouse(slug) {
    const { body } = await getJson(`https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(slug)}/jobs?content=true`);
    if (!body || !Array.isArray(body.jobs)) return null;
    return body.jobs.map((j) => ({
      id: String(j.id),
      board: 'greenhouse',
      url: j.absolute_url,
      title: j.title,
      company: j.company_name || prettySlug(slug),
      location: j.location?.name ?? null,
      description: htmlToText(j.content),
    }));
  },
  async lever(slug, region = '') {
    const { body } = await getJson(`https://api${region}.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`);
    if (!Array.isArray(body)) return null;
    return body.map((j) => ({
      id: j.id,
      board: 'lever',
      url: j.hostedUrl,
      title: j.text,
      company: prettySlug(slug),
      location: j.categories?.allLocations?.join('; ') || j.categories?.location || null,
      description: [
        j.descriptionPlain,
        ...(j.lists ?? []).map((l) => `${l.text}\n${htmlToText(l.content)}`),
        j.additionalPlain,
      ].filter(Boolean).join('\n\n').trim() || null,
    }));
  },
  async ashby(slug) {
    const { body } = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}`);
    if (!body || !Array.isArray(body.jobs)) return null;
    return body.jobs.filter((j) => j.isListed !== false).map((j) => ({
      id: j.id,
      board: 'ashby',
      url: j.jobUrl,
      title: j.title,
      company: body.organizationName || prettySlug(slug),
      location: [j.location, ...(j.secondaryLocations ?? []).map((l) => l.location)].filter(Boolean).join('; ') || null,
      description: j.descriptionPlain || htmlToText(j.descriptionHtml),
    }));
  },
};

const publicJob = ({ id, ...j }) => ({ found: true, ...j });

// ---------- mode 1: by URL ----------
function parseJobUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const parts = u.pathname.split('/').filter(Boolean);
  if (/(^|\.)greenhouse\.io$/.test(host)) {
    // embed form: boards.greenhouse.io/embed/job_app?for=slug&token=123
    if (parts[0] === 'embed') return { board: 'greenhouse', slug: u.searchParams.get('for'), id: u.searchParams.get('token') };
    const i = parts.indexOf('jobs');
    return { board: 'greenhouse', slug: parts[0], id: i >= 0 ? parts[i + 1] : u.searchParams.get('gh_jid') };
  }
  if (/^jobs(\.eu)?\.lever\.co$/.test(host)) return { board: 'lever', slug: parts[0], id: parts[1], region: host.includes('.eu.') ? '.eu' : '' };
  if (host === 'jobs.ashbyhq.com') return { board: 'ashby', slug: parts[0], id: parts[1] };
  return null;
}

async function byUrl(raw) {
  const p = parseJobUrl(raw);
  if (!p || !p.slug) return notFound({ url: raw, error: 'URL is not a recognised Greenhouse, Lever or Ashby job link' });
  const jobs = await boards[p.board](decodeURIComponent(p.slug), p.region);
  if (!jobs) return notFound({ board: p.board, url: raw, error: `no public ${p.board} board for "${p.slug}"` });
  const job = p.id ? jobs.find((j) => j.id === String(p.id)) : null;
  if (!job) return notFound({ board: p.board, url: raw, company: prettySlug(p.slug), error: p.id ? 'job is closed or no longer listed' : 'no job id in URL' });
  return publicJob(job);
}

// ---------- mode 2: by company + title ----------
function slugCandidates(company) {
  const base = company.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ').trim();
  const trimmed = base.replace(/\b(private|pvt|limited|ltd|inc|llc|corp|corporation|co|company|technologies|technology|labs|software|solutions|india|hq)\b/g, ' ').replace(/\s+/g, ' ').trim() || base;
  const set = new Set();
  for (const s of [base, trimmed]) {
    set.add(s.replace(/\s+/g, ''));
    set.add(s.replace(/\s+/g, '-'));
  }
  set.add(trimmed.split(' ')[0]);
  set.add(`${trimmed.replace(/\s+/g, '')}hq`);
  return [...set].filter(Boolean);
}

async function byCompany(company, title) {
  const slugs = slugCandidates(company);
  const tasks = [];
  for (const slug of slugs) for (const board of ['greenhouse', 'lever', 'ashby']) tasks.push(boards[board](slug).catch(() => null));
  const all = (await Promise.all(tasks)).filter(Boolean).flat();
  if (!all.length) return notFound({ company, error: `no public Greenhouse, Lever or Ashby board found (tried slugs: ${slugs.join(', ')})` });
  let best = null, bestScore = 0;
  for (const j of all) {
    const s = titleScore(title, j.title);
    if (s > bestScore) { best = j; bestScore = s; }
  }
  if (!best || bestScore < MIN_TITLE_SCORE) {
    return notFound({ board: all[0].board, company: all[0].company, error: `board found (${all.length} open jobs) but no title close to "${title}"` });
  }
  return { ...publicJob(best), matchScore: Number(bestScore.toFixed(2)) };
}

// ---------- main ----------
if (typeof args.url === 'string') {
  print(await byUrl(args.url));
} else if (typeof args.company === 'string' && typeof args.title === 'string') {
  print(await byCompany(args.company, args.title));
} else {
  console.error('Usage:\n  node scripts/check-posting.mjs --url "<greenhouse|lever|ashby job url>"\n  node scripts/check-posting.mjs --company "Razorpay" --title "Frontend Engineer"');
  process.exit(1);
}
