// Gecko Daily — pick selection, risk meter and plain-language copy.
//
// Pure functions only: no I/O, no network, no API keys. The sync script
// (scripts/sync.py) fetches live CoinGecko onchain data, feeds pool objects
// into these functions, and stores the precomputed copy in data/snapshot.json.
// The browser app only renders the snapshot — it never calls these functions.
//
// Framing rule: picks are ranked by ACTIVITY (how busy a token is today),
// never by quality or expected return. Nothing here is a trading signal:
// no BUY/SELL, no backtest, no PnL anywhere in this project.

export const SOL_MINT = 'So11111111111111111111111111111111111111112';

// Long-tail guardrails: a pick must be a small, SOL-paired, genuinely
// active token. Big caps (TRUMP, ZEC, ...) and dust pools never qualify.
export const MIN_FDV_USD = 20_000;
export const MAX_FDV_USD = 20_000_000;
export const MIN_LIQUIDITY_USD = 10_000;
export const MIN_VOLUME_24H_USD = 10_000;
export const MIN_POOL_AGE_HOURS = 6;

const DEX_NAMES = {
  pumpswap: 'PumpSwap',
  raydium: 'Raydium',
  orca: 'Orca',
  meteora: 'Meteora',
  pumpfun: 'Pump.fun',
};

export function dexName(dexId) {
  return DEX_NAMES[dexId] || dexId || 'a Solana DEX';
}

/** "Jesus / SOL" -> "Jesus". Returns null when the name is unusable. */
export function baseTokenName(pool) {
  const raw = pool?.attributes?.name;
  if (typeof raw !== 'string') return null;
  const base = raw.split('/')[0].trim();
  return base.length > 0 && base.length <= 40 ? base : null;
}

/** Token mint address from the pool's base_token relationship. */
export function tokenAddress(pool) {
  const id = pool?.relationships?.base_token?.data?.id;
  if (typeof id !== 'string') return null;
  return id.replace(/^solana_/, '');
}

export function quoteIsSol(pool) {
  const id = pool?.relationships?.quote_token?.data?.id;
  return typeof id === 'string' && id.replace(/^solana_/, '') === SOL_MINT;
}

export function poolAgeHours(pool, nowMs) {
  const created = Date.parse(pool?.attributes?.pool_created_at || '');
  if (Number.isNaN(created)) return null;
  return (nowMs - created) / 3_600_000;
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function poolNumbers(pool) {
  const a = pool?.attributes || {};
  const pc = a.price_change_percentage || {};
  const tx = a.transactions?.h24 || {};
  const vol = a.volume_usd || {};
  return {
    priceUsd: num(a.base_token_price_usd),
    fdvUsd: num(a.fdv_usd),
    liquidityUsd: num(a.reserve_in_usd),
    change24: num(pc.h24),
    changeH1: num(pc.h1),
    changeH6: num(pc.h6),
    volume24: num(vol.h24),
    volumeH1: num(vol.h1),
    buys24: Number.isFinite(tx.buys) ? tx.buys : null,
    sells24: Number.isFinite(tx.sells) ? tx.sells : null,
    traders24: Number.isFinite(tx.unique_traders) ? tx.unique_traders : null,
    poolAddress: a.address || null,
    createdAt: a.pool_created_at || null,
    dexId: pool?.relationships?.dex?.data?.id || null,
  };
}

/**
 * Eligibility check. Returns { ok: boolean, reasons: string[] }.
 * A pool that fails any hard guardrail is out — no exceptions.
 */
export function eligible(pool, nowMs) {
  const reasons = [];
  const n = poolNumbers(pool);
  if (!baseTokenName(pool)) reasons.push('no usable token name');
  if (!tokenAddress(pool)) reasons.push('no token address');
  if (!quoteIsSol(pool)) reasons.push('not paired with SOL');
  if (n.fdvUsd === null) reasons.push('no FDV');
  else if (n.fdvUsd < MIN_FDV_USD) reasons.push('FDV too small');
  else if (n.fdvUsd > MAX_FDV_USD) reasons.push('FDV too big for long-tail');
  if (n.liquidityUsd === null) reasons.push('no liquidity figure');
  else if (n.liquidityUsd < MIN_LIQUIDITY_USD) reasons.push('liquidity too thin');
  if (n.volume24 === null) reasons.push('no 24h volume');
  else if (n.volume24 < MIN_VOLUME_24H_USD) reasons.push('too little trading today');
  const age = poolAgeHours(pool, nowMs);
  if (age === null) reasons.push('no creation date');
  else if (age < MIN_POOL_AGE_HOURS) reasons.push('pool is minutes old');
  else if (age < 0) reasons.push('creation date is in the future');
  return { ok: reasons.length === 0, reasons };
}

/** Keep only the busiest pool per token (same token can have several pools). */
export function dedupeByToken(pools) {
  const best = new Map();
  for (const pool of pools) {
    const addr = tokenAddress(pool);
    if (!addr) continue;
    const vol = poolNumbers(pool).volume24 ?? -1;
    const cur = best.get(addr);
    if (!cur || vol > (poolNumbers(cur).volume24 ?? -1)) best.set(addr, pool);
  }
  return [...best.values()];
}

/**
 * Buzz score: how busy is this token today? Log-scaled so one giant pool
 * cannot swamp the list, plus a capped bonus for big price moves (up or
 * down — movement is the story, not direction).
 */
export function buzzScore(pool) {
  const n = poolNumbers(pool);
  const log10 = (x) => Math.log10(Math.max(1, x || 0));
  let score = 0;
  score += 2.0 * log10(n.volume24);
  score += 1.5 * log10(n.traders24);
  score += 0.5 * log10((n.buys24 || 0) + (n.sells24 || 0));
  score += Math.min(Math.abs(n.change24 ?? 0), 500) / 50;
  return score;
}

/** Rank eligible pools by buzz and take the top n (default 5). */
export function pickDaily(pools, nowMs, n = 5) {
  const ok = dedupeByToken(pools).filter((p) => eligible(p, nowMs).ok);
  ok.sort((a, b) => buzzScore(b) - buzzScore(a));
  return ok.slice(0, n);
}

/**
 * Holder concentration: share of supply held by the top 10 wallets,
 * EXCLUDING the liquidity-pool wallet itself (label "LP") — the pool
 * holding tokens is normal, not concentration. Returns null when the
 * holder list is missing or unusable.
 */
export function topHoldersShare(holdersResponse) {
  const holders = holdersResponse?.data?.attributes?.holders;
  if (!Array.isArray(holders) || holders.length === 0) return null;
  const people = holders.filter((h) => h.label !== 'LP');
  if (people.length === 0) return null;
  const top10 = people.slice(0, 10);
  const share = top10.reduce((s, h) => s + (num(h.percentage) ?? 0), 0);
  return {
    sharePct: Math.round(share * 100) / 100,
    wallets: top10.map((h) => ({
      address: h.address,
      pct: num(h.percentage),
      label: h.label || null,
    })),
  };
}

/**
 * Plain-words risk meter. Points come from observable facts only:
 * thin liquidity, concentrated holders, wild daily moves, very young
 * pool, very small size. Level: Low (0-1), Medium (2-3), High (4+).
 * The reason names the single biggest driver, in plain words.
 */
export function riskMeter(pool, holdersShare) {
  const n = poolNumbers(pool);
  const age = poolAgeHours(pool, Date.now());
  let points = 0;
  const drivers = [];
  if (n.liquidityUsd !== null && n.liquidityUsd < 25_000) {
    points += 2;
    drivers.push({ w: 2, reason: `Very little money in the pool ($${fmtUsd(n.liquidityUsd)}) — the price can swing sharply on a single trade.` });
  } else if (n.liquidityUsd !== null && n.liquidityUsd < 100_000) {
    points += 1;
    drivers.push({ w: 1, reason: `The pool is on the small side ($${fmtUsd(n.liquidityUsd)}), so prices can move fast.` });
  }
  if (holdersShare !== null && holdersShare.sharePct > 40) {
    points += 2;
    drivers.push({ w: 2, reason: `A few wallets hold ${holdersShare.sharePct}% of the supply between them — if one sells, the price can drop hard.` });
  } else if (holdersShare !== null && holdersShare.sharePct > 25) {
    points += 1;
    drivers.push({ w: 1, reason: `${holdersShare.sharePct}% of the supply sits in the ten biggest wallets.` });
  }
  const move = Math.abs(n.change24 ?? 0);
  if (move > 100) {
    points += 2;
    drivers.push({ w: 2, reason: `The price moved ${fmtPct(n.change24)} in one day — this token is very jumpy.` });
  } else if (move > 50) {
    points += 1;
    drivers.push({ w: 1, reason: `The price moved ${fmtPct(n.change24)} in one day — a big daily swing.` });
  }
  if (age !== null && age < 24) {
    points += 1;
    drivers.push({ w: 1, reason: 'This token is less than a day old — brand-new tokens are the most unpredictable.' });
  }
  if (n.fdvUsd !== null && n.fdvUsd < 100_000) {
    points += 1;
    drivers.push({ w: 1, reason: `This is a very small token (about $${fmtUsd(n.fdvUsd)} total value).` });
  }
  const level = points >= 4 ? 'High' : points >= 2 ? 'Medium' : 'Low';
  drivers.sort((a, b) => b.w - a.w);
  let reason = drivers[0]?.reason;
  if (!reason) {
    const moveWord = move > 20 ? `though the price still moved ${fmtPct(n.change24)} today` : `and the price moved a modest ${fmtPct(n.change24)} today`;
    reason = `Decent liquidity ($${fmtUsd(n.liquidityUsd)}), holders are spread out, ${moveWord}.`;
  }
  return { level, points, reason };
}

/** "Why is it moving?" — 1-2 sentences built only from real numbers. */
export function whyMoving(pool) {
  const n = poolNumbers(pool);
  const parts = [];
  if (n.change24 !== null) {
    const dir = n.change24 > 0.5 ? `Up ${fmtPct(n.change24)} in the last 24 hours` : n.change24 < -0.5 ? `Down ${fmtPct(n.change24)} in the last 24 hours` : 'Almost flat in the last 24 hours';
    parts.push(`${dir}.`);
  }
  if (n.changeH1 !== null && n.change24 !== null) {
    if (n.changeH1 > 2 && n.change24 < 0) {
      parts.push(`It bounced ${fmtPct(n.changeH1)} in the last hour after falling most of the day.`);
    } else if (n.changeH1 < -2 && n.change24 > 0) {
      parts.push(`It slipped ${fmtPct(n.changeH1)} in the last hour after rising most of the day.`);
    } else if (Math.abs(n.changeH1) > 5) {
      parts.push(`The move sped up in the last hour (${fmtPct(n.changeH1)}).`);
    }
  }
  if (n.volume24 !== null && n.traders24 !== null) {
    parts.push(`About $${fmtUsd(n.volume24)} changed hands today, and ${fmtInt(n.traders24)} people traded it.`);
  }
  if (n.buys24 !== null && n.sells24 !== null && n.buys24 + n.sells24 > 0) {
    if (n.buys24 > n.sells24 * 1.2) {
      parts.push(`Buyers outnumbered sellers (${fmtInt(n.buys24)} buys vs ${fmtInt(n.sells24)} sells).`);
    } else if (n.sells24 > n.buys24 * 1.2) {
      parts.push(`Sellers outnumbered buyers (${fmtInt(n.sells24)} sells vs ${fmtInt(n.buys24)} buys).`);
    }
  }
  return parts.join(' ');
}

/** "What is this token?" — observable facts only, never an invented story. */
export function whatIsIt(pool) {
  const n = poolNumbers(pool);
  const name = baseTokenName(pool);
  const dex = dexName(n.dexId);
  const created = n.createdAt ? new Date(n.createdAt).toISOString().slice(0, 10) : null;
  const bits = [];
  bits.push(`A Solana token called ${name}, trading on ${dex} against SOL${created ? ` since ${created}` : ''}.`);
  if (n.fdvUsd !== null) bits.push(`Its total value is about $${fmtUsd(n.fdvUsd)}.`);
  return bits.join(' ');
}

/**
 * Sparkline points from hourly OHLCV bars (newest first from the API).
 * Returns up to `maxPoints` closes, oldest first, plus the time range.
 */
export function sparkPoints(ohlcvResponse, maxPoints = 28) {
  const list = ohlcvResponse?.data?.attributes?.ohlcv_list;
  if (!Array.isArray(list) || list.length === 0) return null;
  const bars = [...list]
    .filter((b) => Array.isArray(b) && Number.isFinite(b[0]) && Number.isFinite(b[4]))
    .sort((a, b) => a[0] - b[0]);
  if (bars.length === 0) return null;
  const recent = bars.slice(-168); // up to 7 days of hourly bars
  const stride = Math.max(1, Math.ceil(recent.length / maxPoints));
  const points = [];
  for (let i = 0; i < recent.length; i += stride) points.push(recent[i][4]);
  const last = recent[recent.length - 1][4];
  if (points[points.length - 1] !== last) points.push(last);
  return {
    points,
    startTs: recent[0][0],
    endTs: recent[recent.length - 1][0],
    hours: Math.round((recent[recent.length - 1][0] - recent[0][0]) / 3600) + 1,
  };
}

export function fmtUsd(v) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`;
  return n.toFixed(0);
}

export function fmtUsdFull(v) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

export function fmtPct(v) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n > 0 ? '+' : ''}${n.toFixed(n >= 100 || n <= -100 ? 0 : 1)}%`;
}

export function fmtInt(v) {
  if (v === null || v === undefined) return '—';
  return Number(v).toLocaleString('en-US');
}

export function fmtPrice(v) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return '—';
  if (n >= 1) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toPrecision(2)}`;
}
