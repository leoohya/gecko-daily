// Gecko Daily — honest screenshots with Playwright's headless Chromium.
//
// Serves public/ on a local port (so data.json loads exactly like on
// GitHub Pages), then takes three real renders of the app's own code:
//   1-home.png      today's 5 picks (mobile viewport)
//   2-detail.png    detail view of the first pick
//   3-watchlist.png watchlist tab, seeded with one watched token
// No mockups, no edits. Any console error or page error fails the run.
// Usage: node scripts/screenshot.mjs
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdir, stat } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire('/home/hatch/workspace/makefun/shot/node_modules/');
const { chromium } = require('playwright');

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC = join(ROOT, 'public');
const OUT = join(ROOT, 'docs', 'screenshots');

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
};

const server = createServer(async (req, res) => {
  try {
    const path = req.url.split('?')[0] === '/' ? '/index.html' : req.url.split('?')[0];
    const file = join(PUBLIC, decodeURIComponent(path));
    if (!file.startsWith(PUBLIC)) throw new Error('outside root');
    await stat(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

const snapshot = JSON.parse(await readFile(join(ROOT, 'data', 'snapshot.json'), 'utf8'));
const firstToken = snapshot.picks[0].tokenAddress;

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
const errors = [];

async function shot(file, setup) {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`${file}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`${file}: ${String(e)}`));
  if (setup && setup.seedWatchlist) {
    await page.addInitScript((addr) => {
      localStorage.setItem('gecko-daily-watchlist', JSON.stringify([addr]));
    }, firstToken);
  }
  await page.goto(base, { waitUntil: 'load' });
  await page.waitForSelector('.card', { timeout: 15000 });
  await page.waitForTimeout(500);
  if (setup && setup.action) await setup.action(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(OUT, file), fullPage: true });
  console.log('shot', file);
  await page.close();
}

await shot('1-home.png');
await shot('2-detail.png', {
  action: async (page) => {
    await page.locator('[data-detail]').first().click();
    await page.waitForSelector('#detail-body .detail-card', { timeout: 15000 });
    await page.waitForTimeout(600);
  },
});
await shot('3-watchlist.png', {
  seedWatchlist: true,
  action: async (page) => {
    await page.locator('#tab-watchlist').click();
    await page.waitForSelector('#watch-list .card', { timeout: 15000 });
    await page.waitForTimeout(400);
  },
});

await browser.close();
server.close();

if (errors.length > 0) {
  console.error(`page errors (${errors.length}):\n` + errors.join('\n'));
  process.exit(2);
}
console.log(JSON.stringify({ ok: true, shots: 3, errors: 0 }));
