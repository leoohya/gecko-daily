// Tests for Gecko Daily pick logic (lib/picks.js).
// Fixtures mimic the real CoinGecko onchain pool shape seen live on 5 Dec 2026.
// Run: node --test test/picks.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  eligible,
  dedupeByToken,
  buzzScore,
  pickDaily,
  topHoldersShare,
  riskMeter,
  whyMoving,
  whatIsIt,
  sparkPoints,
  baseTokenName,
  tokenAddress,
} from '../lib/picks.js';

const SOL = 'So11111111111111111111111111111111111111112';
const NOW = Date.parse('2026-12-05T12:00:00Z');

function pool(over = {}) {
  const p = {
    attributes: {
      name: 'Test / SOL',
      address: 'PoolAddr1111111111111111111111111111111111',
      pool_created_at: '2026-12-01T00:00:00Z',
      base_token_price_usd: '0.001',
      fdv_usd: '1000000',
      reserve_in_usd: '200000',
      price_change_percentage: { h1: '5', h6: '10', h24: '20' },
      transactions: {
        h24: { buys: 1000, sells: 800, buyers: 500, sellers: 400, unique_traders: 900 },
      },
      volume_usd: { h1: '50000', h24: '500000' },
    },
    relationships: {
      base_token: { data: { id: 'solana_TokenAddr11111111111111111111111111111111', type: 'token' } },
      quote_token: { data: { id: `solana_${SOL}`, type: 'token' } },
      dex: { data: { id: 'raydium', type: 'dex' } },
    },
  };
  // shallow-merge overrides at the attributes / relationships level
  if (over.attributes) Object.assign(p.attributes, over.attributes);
  if (over.price_change_percentage) Object.assign(p.attributes.price_change_percentage, over.price_change_percentage);
  if (over.transactions_h24) Object.assign(p.attributes.transactions.h24, over.transactions_h24);
  if (over.volume_usd) Object.assign(p.attributes.volume_usd, over.volume_usd);
  if (over.relationships) Object.assign(p.relationships, over.relationships);
  if (over.name) p.attributes.name = over.name;
  return p;
}

test('baseTokenName and tokenAddress parse the pool shape', () => {
  const p = pool();
  assert.equal(baseTokenName(p), 'Test');
  assert.equal(tokenAddress(p), 'TokenAddr11111111111111111111111111111111');
});

test('eligible: a healthy long-tail pool passes', () => {
  assert.deepEqual(eligible(pool(), NOW), { ok: true, reasons: [] });
});

test('eligible: rejects big caps, dust, thin liquidity, non-SOL pairs, newborn pools', () => {
  assert.equal(eligible(pool({ attributes: { fdv_usd: '50000000' } }), NOW).ok, false);
  assert.equal(eligible(pool({ attributes: { fdv_usd: '5000' } }), NOW).ok, false);
  assert.equal(eligible(pool({ attributes: { reserve_in_usd: '500' } }), NOW).ok, false);
  assert.equal(eligible(pool({ attributes: { volume_usd: { h24: '100' } } }), NOW).ok, false);
  assert.equal(
    eligible(pool({ relationships: { quote_token: { data: { id: 'solana_USDC11111111111111111111111111111111', type: 'token' } } } }), NOW).ok,
    false,
  );
  assert.equal(eligible(pool({ attributes: { pool_created_at: '2026-12-05T11:00:00Z' } }), NOW).ok, false);
  assert.equal(eligible(pool({ attributes: { pool_created_at: '2026-12-05T05:00:00Z' } }), NOW).ok, true); // 7h old
});

test('dedupeByToken keeps the busiest pool per token', () => {
  const a = pool({ attributes: { volume_usd: { h24: '100000' } } });
  const b = pool({ attributes: { address: 'PoolAddr2222222222222222222222222222222222', volume_usd: { h24: '900000' } } });
  const out = dedupeByToken([a, b]);
  assert.equal(out.length, 1);
  assert.equal(out[0].attributes.address, 'PoolAddr2222222222222222222222222222222222');
});

test('buzzScore ranks busier pools higher, and pickDaily returns 5 in order', () => {
  const quiet = pool({ name: 'Quiet / SOL', attributes: { volume_usd: { h24: '20000' } }, transactions_h24: { buys: 10, sells: 10, unique_traders: 12 } });
  const loud = pool({ name: 'Loud / SOL', attributes: { volume_usd: { h24: '5000000' } }, transactions_h24: { buys: 50000, sells: 40000, unique_traders: 15000 } });
  assert.ok(buzzScore(loud) > buzzScore(quiet));
  const many = Array.from({ length: 7 }, (_, i) =>
    pool({
      name: `T${i} / SOL`,
      attributes: { volume_usd: { h24: String(20000 + i * 100000) } },
      relationships: { base_token: { data: { id: `solana_Token${i}111111111111111111111111111111`, type: 'token' } } },
    }),
  );
  const picks = pickDaily(many, NOW);
  assert.equal(picks.length, 5);
  assert.equal(baseTokenName(picks[0]), 'T6'); // busiest first
  assert.equal(baseTokenName(picks[4]), 'T2');
});

test('topHoldersShare excludes the LP wallet and sums the top 10', () => {
  const resp = {
    data: {
      attributes: {
        holders: [
          { rank: 1, address: 'LPaddr', label: 'LP', percentage: '5.0' },
          { rank: 2, address: 'A', label: null, percentage: '3.0' },
          { rank: 3, address: 'B', label: null, percentage: '2.0' },
        ],
      },
    },
  };
  const out = topHoldersShare(resp);
  assert.equal(out.sharePct, 5);
  assert.equal(out.wallets.length, 2);
  assert.equal(out.wallets[0].address, 'A');
  assert.equal(topHoldersShare({ data: {} }), null);
  assert.equal(topHoldersShare(null), null);
});

test('riskMeter: healthy token is Low, thin + concentrated + wild is High', () => {
  const calm = pool({ attributes: { reserve_in_usd: '1000000', pool_created_at: '2025-01-01T00:00:00Z' }, price_change_percentage: { h24: '5' } });
  const low = riskMeter(calm, { sharePct: 10, wallets: [] });
  assert.equal(low.level, 'Low');
  const wild = pool({ attributes: { reserve_in_usd: '12000', pool_created_at: '2026-12-05T10:00:00Z', fdv_usd: '50000' }, price_change_percentage: { h24: '250' } });
  const high = riskMeter(wild, { sharePct: 55, wallets: [] });
  assert.equal(high.level, 'High');
  assert.match(high.reason, /little money|wallets hold|moved/);
  const mid = pool({ attributes: { reserve_in_usd: '60000', pool_created_at: '2025-01-01T00:00:00Z' }, price_change_percentage: { h24: '60' } });
  assert.equal(riskMeter(mid, { sharePct: 30, wallets: [] }).level, 'Medium');
  // A Low token can still have a big daily move — the reason must not call it "modest".
  const lowBigMove = pool({ attributes: { reserve_in_usd: '1000000', pool_created_at: '2025-01-01T00:00:00Z' }, price_change_percentage: { h24: '-35' } });
  const lowBig = riskMeter(lowBigMove, { sharePct: 10, wallets: [] });
  assert.equal(lowBig.level, 'Low');
  assert.doesNotMatch(lowBig.reason, /modest/);
  assert.match(lowBig.reason, /-35/);
});

test('whyMoving uses real numbers and the direction words match the sign', () => {
  const up = whyMoving(pool());
  assert.match(up, /Up \+20/);
  assert.match(up, /\$500K changed hands/);
  assert.match(up, /900 people traded it/);
  assert.doesNotMatch(up, /undefined|NaN/);
  const down = whyMoving(pool({ price_change_percentage: { h1: '8', h24: '-30' } }));
  assert.match(down, /Down -30/);
  assert.match(down, /bounced \+8\.0% in the last hour after falling/);
  const flat = whyMoving(pool({ price_change_percentage: { h1: '0.1', h24: '0.2' } }));
  assert.match(flat, /Almost flat/);
});

test('whatIsIt states facts only (name, DEX, pair, date, value)', () => {
  const s = whatIsIt(pool());
  assert.match(s, /Test/);
  assert.match(s, /Raydium/);
  assert.match(s, /against SOL/);
  assert.match(s, /2026-12-01/);
  assert.match(s, /\$1\.0M/);
  assert.doesNotMatch(s, /buy|sell|profit|recommend/i);
});

test('sparkPoints sorts ascending, keeps first and last close, caps length', () => {
  const bars = Array.from({ length: 100 }, (_, i) => [1796400000 - i * 3600, 1, 1, 1, 100 - i, 10]);
  const out = sparkPoints({ data: { attributes: { ohlcv_list: bars } } });
  assert.ok(out.points.length <= 28);
  assert.equal(out.points[0], 1); // oldest close (100 - 99)
  assert.equal(out.points[out.points.length - 1], 100); // newest close
  assert.ok(out.hours >= 99);
  assert.equal(sparkPoints({ data: { attributes: { ohlcv_list: [] } } }), null);
  assert.equal(sparkPoints(null), null);
});

test('no trading-signal language in any generated copy', () => {
  const p = pool();
  const texts = [whyMoving(p), whatIsIt(p), riskMeter(p, { sharePct: 12, wallets: [] }).reason];
  for (const t of texts) {
    assert.doesNotMatch(t, /\bBUY\b|\bSELL\b|backtest|PnL|win rate/i);
  }
});
