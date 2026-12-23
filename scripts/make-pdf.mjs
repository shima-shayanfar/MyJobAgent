#!/usr/bin/env node
// Render an HTML file to an A4 PDF next to it (same name, .pdf), with print backgrounds.
// Usage: node scripts/make-pdf.mjs jobs/SLUG/resume.html
// Prints JSON: { pdf, pages }

import path from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import puppeteer from 'puppeteer';

const input = process.argv[2];
if (!input || !/\.html?$/i.test(input)) {
  console.error('Usage: node scripts/make-pdf.mjs jobs/SLUG/resume.html');
  process.exit(1);
}
const htmlPath = path.resolve(process.cwd(), input);
if (!existsSync(htmlPath)) {
  console.error(`make-pdf error: file not found: ${input}`);
  process.exit(1);
}
const pdfPath = htmlPath.replace(/\.html?$/i, '.pdf');

// Count pages from the PDF's page objects (Chrome writes one /Type /Page per page).
function countPages(buf) {
  const s = buf.toString('latin1');
  const pages = s.match(/\/Type\s*\/Page(?![a-zA-Z])/g)?.length ?? 0;
  if (pages) return pages;
  const counts = [...s.matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  return counts.length ? Math.max(...counts) : null;
}

let browser;
try {
  browser = await puppeteer.launch({ headless: true });
  const page = await browser.newPage();
  await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.emulateMediaType('print');
  const pdf = Buffer.from(await page.pdf({
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true, // an @page rule in the HTML can set its own margins
  }));
  writeFileSync(pdfPath, pdf);
  console.log(JSON.stringify({ pdf: path.relative(process.cwd(), pdfPath).replace(/\\/g, '/'), pages: countPages(pdf) }, null, 2));
} catch (e) {
  console.error(`make-pdf error: ${e.message.split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
