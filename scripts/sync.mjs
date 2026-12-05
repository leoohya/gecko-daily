// Gecko Daily — live data sync.
//
// Fetches real CoinGecko onchain data through the registered custom.coingecko
// helper (the API key lives in the connection, never in this file or in the
// snapshot), picks today's 5 most active long-tail Solana tokens with the
// tested logic in lib/picks.js, and writes data/snapshot.json — the static
// snapshot the site renders. Nothing is invented: if the API fails or fewer
// than 5 eligible picks exist, the sync fails loudly instead of guessing.
//
// Usage: node scripts/sync.mjs
// Output: one JSON summary line on stdout; exit 0 on success, 2 on failure.
import { execFile } from 'node:child_process';
import { writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  pickDaily,
  buzzScore,
  topHoldersShare,
  riskMeter,
  whyMoving,
  whatIsIt,
  sparkPoints,
  baseTokenName,
  tokenAddress,
  poolNumbers,
  poolAgeHours,
} from '../lib/picks.js';
import { parseMintAccount, safetyCheck } from '../lib/safety.js';

const run = promisify(execFile);
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HELPER = '/home/hatch/workspace/custom-connectors/custom.coingecko/bin/coingecko.py';
const SNAPSHOT = join(ROOT, 'data', 'snapshot.json');
const SOLANA_RPC = 'https://api.mainnet-beta.solana.com';

/**
 * Read a token's mint account from the public Solana RPC (no key needed)
 * and parse its authorities. Returns the parseMintAccount result, or null
 * when the RPC fails or the account is not a usable mint — the caller
 * must show "unknown", never guess.
 */
async function fetchMint(token) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    const res = await fetch(SOLANA_RPC, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccountInfo',
        params: [token, { encoding: 'base64' }],
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const value = json?.result?.value;
    if (!value) return null;
    return parseMintAccount(value.data, value.owner);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function api(args) {
  const { stdout } = await run('python3', [HELPER, ...args], { timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function main() {
  const started = Date.now();
  const nowMs = Date.now();
  const errors = [];

  const [trending, fresh] = await Promise.allSettled([
    api(['trending-pools']),
    api(['new-pools']),
  ]);
  const candidates = [];
  if (trending.status === 'fulfilled') candidates.push(...(trending.value.data || []));
  else errors.push(`trending-pools: ${trending.reason.message}`);
  if (fresh.status === 'fulfilled') candidates.push(...(fresh.value.data || []));
  else errors.push(`new-pools: ${fresh.reason.message}`);
  if (candidates.length === 0) {
    console.log(JSON.stringify({ ok: false, error: 'no pool lists', errors }));
    process.exit(2);
  }

  const picks = pickDaily(candidates, nowMs, 5);
  if (picks.length < 5) {
    console.log(JSON.stringify({ ok: false, error: `only ${picks.length} eligible picks`, errors }));
    process.exit(2);
  }

  const out = [];
  for (let i = 0; i < picks.length; i++) {
    const pool = picks[i];
    const n = poolNumbers(pool);
    const token = tokenAddress(pool);
    let holders = null;
    let spark = null;
    let mint = null;
    try {
      holders = topHoldersShare(await api(['top-holders', token]));
    } catch (e) {
      errors.push(`top-holders ${token.slice(0, 8)}: ${e.message}`);
    }
    try {
      spark = sparkPoints(await api(['pool-ohlcv', n.poolAddress, '--timeframe', 'hour', '--aggregate', '1']));
    } catch (e) {
      errors.push(`ohlcv ${n.poolAddress.slice(0, 8)}: ${e.message}`);
    }
    try {
      mint = await fetchMint(token);
    } catch (e) {
      errors.push(`mint ${token.slice(0, 8)}: ${e.message}`);
    }
    const risk = riskMeter(pool, holders);
    const age = poolAgeHours(pool, nowMs);
    const safety = safetyCheck({
      mint,
      holdersSharePct: holders ? holders.sharePct : null,
      liquidityUsd: n.liquidityUsd,
      poolAgeHours: age === null ? null : age,
    });
    out.push({
      rank: i + 1,
      name: baseTokenName(pool),
      tokenAddress: token,
      poolAddress: n.poolAddress,
      dex: n.dexId,
      priceUsd: n.priceUsd,
      change24: n.change24,
      changeH1: n.changeH1,
      volume24: n.volume24,
      traders24: n.traders24,
      buys24: n.buys24,
      sells24: n.sells24,
      liquidityUsd: n.liquidityUsd,
      fdvUsd: n.fdvUsd,
      createdAt: n.createdAt,
      ageHours: poolAgeHours(pool, nowMs) === null ? null : Math.round(poolAgeHours(pool, nowMs) * 10) / 10,
      buzz: Math.round(buzzScore(pool) * 100) / 100,
      risk,
      safety,
      why: whyMoving(pool),
      what: whatIsIt(pool),
      holders: holders ? { sharePct: holders.sharePct, wallets: holders.wallets.slice(0, 5) } : null,
      spark,
    });
  }

  const snapshot = {
    meta: {
      generatedAt: new Date(nowMs).toISOString(),
      date: new Date(nowMs).toISOString().slice(0, 10),
      source: 'CoinGecko Pro API — onchain data, Solana network',
      note: 'Snapshot, not live prices. Picks are ranked by trading activity, not by quality.',
    },
    picks: out,
  };

  mkdirSync(join(ROOT, 'data'), { recursive: true });
  const tmp = `${SNAPSHOT}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(snapshot, null, 2)}\n`);
  renameSync(tmp, SNAPSHOT);

  console.log(JSON.stringify({
    ok: true,
    picks: out.map((p) => ({ rank: p.rank, name: p.name, risk: p.risk.level, safety: p.safety.verdict, change24: p.change24 })),
    errors,
    elapsedMs: Date.now() - started,
  }));
  process.exit(0);
}

main().catch((e) => {
  console.log(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }));
  process.exit(2);
});
