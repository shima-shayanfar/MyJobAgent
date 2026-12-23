#!/usr/bin/env node
// Build pre-filled compose links.
// Usage: node scripts/links.mjs gmail [--to a@b.com] --subject "..." --body "..."
// Prints the link to stdout. Warns on stderr if it's longer than 2000 characters.

const MAX_SAFE_LENGTH = 2000;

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

const USAGE = 'Usage: node scripts/links.mjs gmail [--to a@b.com] --subject "..." --body "..."';
const args = parseArgs(process.argv.slice(2));
const str = (k) => (typeof args[k] === 'string' ? args[k] : '');

// Shells can't easily pass real newlines, so a literal "\n" in the body counts as one.
const unescape = (s) => s.replace(/\\r\\n|\\n/g, '\n');

function warnIfLong(link) {
  if (link.length > MAX_SAFE_LENGTH) {
    console.error(`warning: link is ${link.length} characters (over ${MAX_SAFE_LENGTH}); some browsers or mail apps may cut it off. Consider a shorter body.`);
  }
}

const command = args._[0];
if (command === 'gmail') {
  if (!str('subject') || !str('body')) { console.error(USAGE); process.exit(1); }
  const params = [
    ['view', 'cm'],
    ['fs', '1'],
    ['to', str('to')],
    ['su', str('subject')],
    ['body', unescape(str('body'))],
  ];
  // encodeURIComponent (not URLSearchParams) so spaces become %20, not "+": Gmail shows "+" literally in some cases.
  const link = 'https://mail.google.com/mail/?' + params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  warnIfLong(link);
  console.log(link);
} else {
  console.error(USAGE);
  process.exit(1);
}
