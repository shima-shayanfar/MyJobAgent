# MyJobAgent

A toolkit for running a job search with AI agents in [Claude Code](https://claude.com/claude-code).

The agents do the thinking: shortlisting roles, tailoring resumes, drafting outreach. The Node.js scripts in `scripts/` do the mechanical work. They call job APIs, read company career pages, find contacts, render PDFs and track who has been contacted. Every script prints JSON, so an agent can read the output directly.

## Requirements

- **Node.js 20.12 or newer** (or 21.7+). The scripts use the built-in `fetch` and `process.loadEnvFile()`.
- **Claude Code**, if you want to run the agents. The scripts also work on their own from a terminal.
- **API keys** for the job search. See [API keys](#api-keys).

## Setup

```bash
git clone https://github.com/shima-shayanfar/MyJobAgent.git
cd MyJobAgent
npm install
```

`npm install` brings in Puppeteer, which downloads its own copy of Chrome for PDF rendering. This takes a minute.

Next, create a `.env` file in the project root:

```
JSEARCH_RAPIDAPI_KEY=
SERPAPI_KEY=
# Optional: needs a work email
HUNTER_API_KEY=
```

Fill in your keys. `.env` is git-ignored and must never be committed. Put keys only in `.env`, never in any file that is tracked by git.

Finally, create the tracker file, which is also git-ignored:

```bash
echo [] > tracker.json
```

## API keys

| Key | Used by | Where to get it | Required? |
|---|---|---|---|
| `JSEARCH_RAPIDAPI_KEY` | `search-jobs.mjs` | [JSearch on RapidAPI](https://rapidapi.com/letscrape-6bRBa3QguO5/api/jsearch) | One of these two |
| `SERPAPI_KEY` | `search-jobs.mjs` | [SerpApi](https://serpapi.com/) | One of these two |
| `HUNTER_API_KEY` | `hunter.mjs` | [Hunter.io](https://hunter.io/) (sign-up needs a work email) | Optional |

The job search works with either key alone, and uses both when both are set. If Hunter has no key, `hunter.mjs` prints `{"enabled": false}` and exits cleanly. Scripts never print your keys.

## Scripts

All commands run from the project root.

### `search-jobs.mjs`: find jobs

```bash
node scripts/search-jobs.mjs --query "frontend developer" --location "Toronto" [--days 14] [--province "Ontario"] [--country ca]
```

- **Sources:** searches JSearch and SerpApi Google Jobs at the same time, up to 2 pages each.
- **Duplicates:** merges the two lists and removes duplicates (same company, similar title), keeping whichever copy has more detail.
- **Output:** an array of `{ title, company, location, remote, salary, postedAt, url, source, api, companyWebsite }`. `api` is `jsearch`, `serpapi` or `both`.
- **Summary line:** printed on stderr, for example `summary: jsearch=18 serpapi=20 duplicates=5 returned=33`.
- **Failures:** if one API fails or runs out of quota, you get a warning and the other API's results. If both fail, you get a warning and `[]`.
- **Location:** the search covers Canada by default (`--country ca`). SerpApi needs a province, which is looked up for common Canadian cities. For other cities, pass `--province`.
- **Other countries:** pass a two-letter code such as `--country us`, and give the full location yourself, for example `--location "Austin, Texas, United States"`.

### `check-posting.mjs`: read a company's own job page

```bash
node scripts/check-posting.mjs --url "https://jobs.lever.co/acme/1234..."
node scripts/check-posting.mjs --company "Shopify" --title "Frontend Engineer"
```

- **Supported boards:** reads public Greenhouse, Lever and Ashby boards. No key is needed.
- **Name lookup:** with `--company`, it guesses the board name and picks the closest matching open job.
- **Output:** `{ found, board, url, title, company, location, description }`. `found` is `false` if the job is closed or can't be found.

### `hunter.mjs`: find people and emails

```bash
node scripts/hunter.mjs domain --domain shopify.com --out jobs/SLUG/hunter.json
node scripts/hunter.mjs find   --domain shopify.com --first Alex --last Martin
node scripts/hunter.mjs verify --email alex.martin@shopify.com
```

| Command | What it does | Output |
|---|---|---|
| `domain` | Lists up to 10 IT-department contacts and the company's email pattern | `{ organization, pattern, acceptAll, people[] }` |
| `find` | Guesses one person's email | `{ email, score }` |
| `verify` | Checks whether an address is deliverable | `{ email, status, score }` |

Results are cached: if the `--out` file already exists, `domain` prints it instead of spending a credit. Errors, including running out of credits, are one line on stderr.

### `make-pdf.mjs`: render a resume

```bash
node scripts/make-pdf.mjs jobs/SLUG/resume.html
```

Renders the HTML to an A4 PDF next to it (`resume.pdf`) and prints `{ pdf, pages }`. Check that `pages` is 1.

`scripts/resume-template.html` is the starting point for every resume: a clean one-page layout that uses system fonts only. Replace each `{{PLACEHOLDER}}`. Copy or delete the blocks marked with `REPEAT` comments (one per job, project, skill group or degree).

### `links.mjs`: pre-filled email links

```bash
node scripts/links.mjs gmail [--to a@b.com] --subject "..." --body "..."
```

- **Output:** prints a Gmail compose link with everything URL-encoded.
- **Recipient:** `--to` is optional.
- **Line breaks:** a literal `\n` in the body becomes a line break.
- **Long links:** warns if the link is over 2,000 characters, since some browsers cut long links off.

### `tracker.mjs`: outreach tracker

```bash
node scripts/tracker.mjs add --job SLUG --person "Name" --channel email|linkedin [--to ADDRESS_OR_URL]
node scripts/tracker.mjs mark --id ID --status sent|replied
node scripts/tracker.mjs followed-up --id ID
node scripts/tracker.mjs due --days 5 [--job SLUG]
node scripts/tracker.mjs list --job SLUG
node scripts/tracker.mjs job-status --job SLUG --set applied|interviewing|rejected|offer
node scripts/tracker.mjs jobs
```

| Command | What it does |
|---|---|
| `add` | Records a drafted message and prints its `id` |
| `mark` | Sets an entry to `sent` (also records the time) or `replied` |
| `followed-up` | Counts a follow-up and resets the send time |
| `due` | Lists emails sent at least N days ago that have had fewer than 2 follow-ups. Skips jobs marked `interviewing`, `rejected` or `offer` |
| `list` | Shows all entries for one job |
| `job-status` | Sets the status of a whole application |
| `jobs` | Lists every job with its status and its drafted, sent and replied counts |

Outreach is tracked per channel: one message to one person by email or LinkedIn.

## Project layout

```
scripts/        Node.js tools (committed)
jobs/           One folder per job, e.g. jobs/acme-frontend-engineer/ (git-ignored)
                  resume.html, resume.pdf, hunter.json, ...
tracker.json    Outreach and application status (git-ignored)
.env            Your API keys (git-ignored)
.claude/        Claude Code settings shared by the agents
```

`jobs/`, `tracker.json` and `.env` hold personal data and stay on your machine.

## Agent permissions

`.claude/settings.json` sets what agents may do without asking:

- **Allowed:** web search and fetch, reading and editing files, and running `node scripts/...`.
- **Denied:** reading `.env`, and any shell command that contains `.env`. This keeps agents from seeing your keys. The scripts load `.env` themselves.

A side effect: a shell command that merely mentions `process.env` or `.envrc` is also blocked. Use the scripts rather than ad-hoc commands that touch environment variables.

## Notes

- **Running several agents at once:** `tracker.json` is written atomically, so a crash can't corrupt it. There is no file lock, though, so two agents writing at the same instant can lose one change.
- **Testing the tracker:** set `TRACKER_FILE` to point the tracker at a scratch file instead of the real one.
