// Gecko Daily — build the static site for GitHub Pages.
//
// Copies public/ into docs/, plus the live snapshot as data.json (in both
// places, so local dev serves the same data). No secrets are ever written:
// the snapshot holds only public market data, and this script refuses to
// finish if any credential-looking string shows up in the output.
//
// Deterministic: run it twice on the same snapshot and docs/ is byte-identical.
// Usage: node scripts/export-static.mjs
import { cpSync, copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PUBLIC = join(ROOT, 'public');
const DOCS = join(ROOT, 'docs');
const SNAPSHOT = join(ROOT, 'data', 'snapshot.json');

const FORBIDDEN = ['hsurr:', 'x-cg-pro-api-key', 'api_key', 'api-key', 'COINGECKO_API_KEY'];

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(full);
  }
  return out.sort();
}

if (!existsSync(SNAPSHOT)) {
  console.error('missing snapshot — run `npm run sync` first');
  process.exit(2);
}

// Snapshot goes to both public/ (local dev) and docs/ (GitHub Pages).
copyFileSync(SNAPSHOT, join(PUBLIC, 'data.json'));
mkdirSync(DOCS, { recursive: true });
cpSync(PUBLIC, DOCS, { recursive: true });
writeFileSync(join(DOCS, '.nojekyll'), '');

// Secret sweep over everything that will be published.
const bad = [];
for (const file of listFiles(DOCS)) {
  const text = readFileSync(file, 'utf8');
  for (const needle of FORBIDDEN) {
    if (text.includes(needle)) bad.push(`${file}: ${needle}`);
  }
}
if (bad.length > 0) {
  console.error('secret-like strings found in output:\n' + bad.join('\n'));
  process.exit(2);
}

const files = listFiles(DOCS).map((f) => f.replace(`${DOCS}/`, ''));
console.log(JSON.stringify({
  ok: true,
  files,
  dataSha256: sha256(join(DOCS, 'data.json')),
}));
