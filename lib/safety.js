// Gecko Daily — token safety checker.
//
// Pure functions only: no I/O, no network, no API keys. The sync script
// fetches the mint account from the public Solana RPC, parses it here, and
// stores the precomputed verdict in data/snapshot.json. The browser app
// only renders the snapshot.
//
// What is checked — real onchain facts only:
//   * mint authority (from the Solana mint account): can anyone still
//     print new tokens?
//   * freeze authority (same source): can anyone freeze token accounts?
//   * holder concentration (CoinGecko top holders, LP wallet excluded)
//   * pool liquidity and pool age (CoinGecko pool data)
// Anything a source cannot answer is reported as "unknown", never guessed.
//
// Framing rule: this is a safety check, not a recommendation. A "Safe"
// verdict means "the creator gave up the dangerous powers and the supply
// is spread out" — it is not a promise the price will hold. Nothing here
// is a trading signal: no BUY/SELL, no backtest, no PnL anywhere.

export const SPL_TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

// SPL Token mint layout (82 bytes). Token-2022 mints start with the same
// 82 bytes, then extension data follows — so the same parse works for both.
//   0..4    mint_authority_option (u32, little-endian; 0 = revoked)
//   4..36   mint_authority pubkey (present only when option is 1)
//   36..44  supply (u64)
//   44      decimals (u8)
//   45      is_initialized (u8)
//   46..50  freeze_authority_option (u32; 0 = revoked)
//   50..82  freeze_authority pubkey (present only when option is 1)
export const MINT_DATA_MIN_LEN = 82;

const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** Base58-encode raw bytes (Solana addresses). Dependency-free. */
export function base58Encode(bytes) {
  if (!bytes || bytes.length === 0) return '';
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  let out = '';
  while (n > 0n) {
    out = B58_ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  let leading = 0;
  while (leading < bytes.length && bytes[leading] === 0) leading++;
  return '1'.repeat(leading) + out;
}

/**
 * Parse a Solana mint account into its authorities.
 *
 * `data` is the account data as a base64 string (or the [base64, encoding]
 * pair the RPC returns). `owner` is the owning program address.
 * Returns null when the account is not a usable token mint (wrong owner,
 * too short, not initialized) — the caller must show "unknown", not guess.
 * Otherwise returns:
 *   { program: 'spl-token' | 'token-2022',
 *     mintAuthority: <base58 address> | null,   // null = power given up
 *     freezeAuthority: <base58 address> | null, // null = power given up
 *     supply: <bigint as string>, decimals: <number> }
 */
export function parseMintAccount(data, owner) {
  const program =
    owner === SPL_TOKEN_PROGRAM
      ? 'spl-token'
      : owner === TOKEN_2022_PROGRAM
        ? 'token-2022'
        : null;
  if (!program) return null;
  const b64 = Array.isArray(data) ? data[0] : data;
  if (typeof b64 !== 'string' || b64.length === 0) return null;
  let bytes;
  try {
    bytes = Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
  if (bytes.length < MINT_DATA_MIN_LEN) return null;
  if (bytes[45] !== 1) return null; // mint account not initialized
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const mintOpt = view.getUint32(0, true);
  const freezeOpt = view.getUint32(46, true);
  const mintAuthority = mintOpt === 1 ? base58Encode(bytes.subarray(4, 36)) : null;
  const freezeAuthority = freezeOpt === 1 ? base58Encode(bytes.subarray(50, 82)) : null;
  return {
    program,
    mintAuthority,
    freezeAuthority,
    supply: view.getBigUint64(36, true).toString(),
    decimals: bytes[44],
  };
}

function fmtUsdShort(v) {
  if (v === null || v === undefined) return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}K`;
  return n.toFixed(0);
}

function shortAddr(addr) {
  if (!addr) return '';
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

/**
 * Safety verdict from the checked facts.
 *
 * Input: { mint, holdersSharePct, liquidityUsd, poolAgeHours }
 *   mint: parseMintAccount result, or null when it could not be read.
 *   holdersSharePct: top-10 non-LP holder share (%), or null when unknown.
 *   liquidityUsd / poolAgeHours: numbers, or null when unknown.
 *
 * Verdicts: 'Safe' | 'Be careful' | 'Risky' | 'Unknown'.
 *   Risky      — at least one check found a real danger.
 *   Be careful — at least one warning, or the mint/freeze powers could
 *                not be verified (not knowing is itself a reason to pause).
 *   Safe       — every check that ran found nothing alarming.
 *   Unknown    — nothing could be checked at all.
 * Returns { verdict, reason, checks: [{ id, label, status, text }] }
 * where status is 'ok' | 'warn' | 'risk' | 'unknown'.
 */
export function safetyCheck(input) {
  const { mint = null, holdersSharePct = null, liquidityUsd = null, poolAgeHours = null } = input || {};
  const checks = [];

  // 1. Mint authority — can anyone print more tokens?
  if (mint === null) {
    checks.push({
      id: 'mint',
      label: 'Can anyone print more?',
      status: 'unknown',
      text: "We couldn't check who can print more tokens — the mint account didn't answer.",
    });
  } else if (mint.mintAuthority === null) {
    checks.push({
      id: 'mint',
      label: 'Can anyone print more?',
      status: 'ok',
      text: 'Nobody can print more of this token — that power was given up.',
    });
  } else {
    checks.push({
      id: 'mint',
      label: 'Can anyone print more?',
      status: 'risk',
      text: `Someone (${shortAddr(mint.mintAuthority)}) can still print new tokens — the supply could grow and dilute everyone else.`,
    });
  }

  // 2. Freeze authority — can anyone lock token accounts?
  if (mint === null) {
    checks.push({
      id: 'freeze',
      label: 'Can anyone freeze accounts?',
      status: 'unknown',
      text: "We couldn't check whether token accounts can be frozen.",
    });
  } else if (mint.freezeAuthority === null) {
    checks.push({
      id: 'freeze',
      label: 'Can anyone freeze accounts?',
      status: 'ok',
      text: "Nobody can freeze token accounts — your tokens can't be locked by the creator.",
    });
  } else {
    checks.push({
      id: 'freeze',
      label: 'Can anyone freeze accounts?',
      status: 'risk',
      text: `Someone (${shortAddr(mint.freezeAuthority)}) can freeze token accounts — your tokens could be locked in place.`,
    });
  }

  // 3. Holder concentration — top 10 non-LP wallets.
  if (holdersSharePct === null || holdersSharePct === undefined || !Number.isFinite(holdersSharePct)) {
    checks.push({
      id: 'holders',
      label: 'How spread out is the supply?',
      status: 'unknown',
      text: "We couldn't see how the supply is spread across wallets.",
    });
  } else if (holdersSharePct > 40) {
    checks.push({
      id: 'holders',
      label: 'How spread out is the supply?',
      status: 'risk',
      text: `A few wallets hold ${holdersSharePct}% of the supply between them — if one sells, the price can drop hard.`,
    });
  } else if (holdersSharePct > 25) {
    checks.push({
      id: 'holders',
      label: 'How spread out is the supply?',
      status: 'warn',
      text: `${holdersSharePct}% of the supply sits in the ten biggest wallets.`,
    });
  } else {
    checks.push({
      id: 'holders',
      label: 'How spread out is the supply?',
      status: 'ok',
      text: `The ten biggest wallets hold only ${holdersSharePct}% of the supply between them.`,
    });
  }

  // 4. Liquidity — how much money sits in the pool.
  if (liquidityUsd === null || liquidityUsd === undefined || !Number.isFinite(liquidityUsd)) {
    checks.push({
      id: 'liquidity',
      label: 'How much money is in the pool?',
      status: 'unknown',
      text: "We couldn't see how much money sits in the trading pool.",
    });
  } else if (liquidityUsd < 25_000) {
    checks.push({
      id: 'liquidity',
      label: 'How much money is in the pool?',
      status: 'risk',
      text: `Very little money in the pool ($${fmtUsdShort(liquidityUsd)}) — the price can swing sharply on a single trade.`,
    });
  } else if (liquidityUsd < 100_000) {
    checks.push({
      id: 'liquidity',
      label: 'How much money is in the pool?',
      status: 'warn',
      text: `The pool is on the small side ($${fmtUsdShort(liquidityUsd)}), so prices can move fast.`,
    });
  } else {
    checks.push({
      id: 'liquidity',
      label: 'How much money is in the pool?',
      status: 'ok',
      text: `There's $${fmtUsdShort(liquidityUsd)} in the pool — enough that small trades don't move the price much.`,
    });
  }

  // 5. Pool age — how long has this been trading?
  if (poolAgeHours === null || poolAgeHours === undefined || !Number.isFinite(poolAgeHours)) {
    checks.push({
      id: 'age',
      label: 'How long has this been trading?',
      status: 'unknown',
      text: "We couldn't tell how old this trading pool is.",
    });
  } else if (poolAgeHours < 24) {
    checks.push({
      id: 'age',
      label: 'How long has this been trading?',
      status: 'warn',
      text: 'This token is less than a day old — brand-new tokens are the most unpredictable.',
    });
  } else if (poolAgeHours < 168) {
    checks.push({
      id: 'age',
      label: 'How long has this been trading?',
      status: 'warn',
      text: `This pool is only ${Math.floor(poolAgeHours / 24)} day${Math.floor(poolAgeHours / 24) === 1 ? '' : 's'} old — new tokens are unpredictable.`,
    });
  } else {
    checks.push({
      id: 'age',
      label: 'How long has this been trading?',
      status: 'ok',
      text: `This pool has been trading for ${Math.floor(poolAgeHours / 24)} days.`,
    });
  }

  const riskCount = checks.filter((c) => c.status === 'risk').length;
  const warnCount = checks.filter((c) => c.status === 'warn').length;
  const okCount = checks.filter((c) => c.status === 'ok').length;
  const mintUnknown = checks.find((c) => c.id === 'mint').status === 'unknown';
  const freezeUnknown = checks.find((c) => c.id === 'freeze').status === 'unknown';

  let verdict;
  let reason;
  if (riskCount > 0) {
    verdict = 'Risky';
    reason = checks.find((c) => c.status === 'risk').text;
  } else if (warnCount > 0 || mintUnknown || freezeUnknown) {
    verdict = 'Be careful';
    const driver = checks.find((c) => c.status === 'warn') || checks.find((c) => c.status === 'unknown');
    reason = driver.text;
  } else if (okCount > 0) {
    verdict = 'Safe';
    reason = 'The checks we could run found nothing alarming.';
  } else {
    verdict = 'Unknown';
    reason = "We couldn't run the safety checks for this token.";
  }

  return { verdict, reason, checks };
}
