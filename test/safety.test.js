// Tests for Gecko Daily token safety checker (lib/safety.js).
// Fixtures are hand-built SPL Token mint accounts (82-byte layout) plus
// real-world shapes: the P=NIS mint read live on 5 Dec 2026 was a
// Token-2022 mint (373 bytes, both authorities revoked).
// Run: node --test test/safety.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  base58Encode,
  parseMintAccount,
  safetyCheck,
  SPL_TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
} from '../lib/safety.js';

/** Build an 82-byte (or longer) mint account buffer. */
function mintBuffer({ mintAuth = null, freezeAuth = null, initialized = 1, extraBytes = 0 } = {}) {
  const buf = Buffer.alloc(82 + extraBytes);
  if (mintAuth) {
    buf.writeUInt32LE(1, 0);
    mintAuth.copy(buf, 4);
  }
  buf.writeBigUInt64LE(1_000_000n, 36);
  buf[44] = 6; // decimals
  buf[45] = initialized;
  if (freezeAuth) {
    buf.writeUInt32LE(1, 46);
    freezeAuth.copy(buf, 50);
  }
  return buf;
}

const AUTH_A = Buffer.alloc(32, 0x2a); // 42 repeated — a fake authority pubkey
const AUTH_B = Buffer.alloc(32, 0x7f);

test('base58Encode: hand-computed vectors', () => {
  assert.equal(base58Encode(Buffer.from([])), '');
  assert.equal(base58Encode(Buffer.from([0])), '1');
  assert.equal(base58Encode(Buffer.from([1])), '2');
  assert.equal(base58Encode(Buffer.from([58])), '21'); // 58 = 1*58 + 0
  assert.equal(base58Encode(Buffer.from([0, 0, 1])), '112');
  assert.equal(base58Encode(Buffer.alloc(32, 0)), '1'.repeat(32));
});

test('parseMintAccount: SPL mint, both authorities revoked', () => {
  const out = parseMintAccount(mintBuffer().toString('base64'), SPL_TOKEN_PROGRAM);
  assert.equal(out.program, 'spl-token');
  assert.equal(out.mintAuthority, null);
  assert.equal(out.freezeAuthority, null);
  assert.equal(out.decimals, 6);
  assert.equal(out.supply, '1000000');
});

test('parseMintAccount: mint authority present is returned', () => {
  const out = parseMintAccount(mintBuffer({ mintAuth: AUTH_A }).toString('base64'), SPL_TOKEN_PROGRAM);
  assert.equal(out.mintAuthority, base58Encode(AUTH_A));
  assert.equal(out.freezeAuthority, null);
});

test('parseMintAccount: freeze authority present is returned', () => {
  const out = parseMintAccount(mintBuffer({ freezeAuth: AUTH_B }).toString('base64'), SPL_TOKEN_PROGRAM);
  assert.equal(out.mintAuthority, null);
  assert.equal(out.freezeAuthority, base58Encode(AUTH_B));
});

test('parseMintAccount: Token-2022 mint (longer data) parses the same base', () => {
  const out = parseMintAccount(
    mintBuffer({ mintAuth: AUTH_A, extraBytes: 291 }).toString('base64'),
    TOKEN_2022_PROGRAM,
  );
  assert.equal(out.program, 'token-2022');
  assert.equal(out.mintAuthority, base58Encode(AUTH_A));
  assert.equal(out.freezeAuthority, null);
});

test('parseMintAccount: accepts the [base64, encoding] RPC pair', () => {
  const out = parseMintAccount([mintBuffer().toString('base64'), 'base64'], SPL_TOKEN_PROGRAM);
  assert.equal(out.program, 'spl-token');
  assert.equal(out.mintAuthority, null);
});

test('parseMintAccount: unusable accounts return null (unknown, never guessed)', () => {
  assert.equal(parseMintAccount(mintBuffer().toString('base64'), 'SomeOtherProgram111111111111111111111111'), null);
  assert.equal(parseMintAccount(Buffer.alloc(40).toString('base64'), SPL_TOKEN_PROGRAM), null);
  assert.equal(parseMintAccount(mintBuffer({ initialized: 0 }).toString('base64'), SPL_TOKEN_PROGRAM), null);
  assert.equal(parseMintAccount('', SPL_TOKEN_PROGRAM), null);
  assert.equal(parseMintAccount(null, SPL_TOKEN_PROGRAM), null);
});

function healthyInput(over = {}) {
  return {
    mint: parseMintAccount(mintBuffer().toString('base64'), SPL_TOKEN_PROGRAM),
    holdersSharePct: 10,
    liquidityUsd: 500_000,
    poolAgeHours: 500,
    ...over,
  };
}

test('safetyCheck: clean token is Safe, all five checks ok', () => {
  const out = safetyCheck(healthyInput());
  assert.equal(out.verdict, 'Safe');
  assert.equal(out.checks.length, 5);
  assert.ok(out.checks.every((c) => c.status === 'ok'));
  assert.match(out.reason, /nothing alarming/);
});

test('safetyCheck: mint authority still held is Risky', () => {
  const mint = parseMintAccount(mintBuffer({ mintAuth: AUTH_A }).toString('base64'), SPL_TOKEN_PROGRAM);
  const out = safetyCheck(healthyInput({ mint }));
  assert.equal(out.verdict, 'Risky');
  assert.equal(out.checks.find((c) => c.id === 'mint').status, 'risk');
  assert.match(out.reason, /print new tokens/);
});

test('safetyCheck: freeze authority still held is Risky', () => {
  const mint = parseMintAccount(mintBuffer({ freezeAuth: AUTH_B }).toString('base64'), SPL_TOKEN_PROGRAM);
  const out = safetyCheck(healthyInput({ mint }));
  assert.equal(out.verdict, 'Risky');
  assert.equal(out.checks.find((c) => c.id === 'freeze').status, 'risk');
  assert.match(out.reason, /freeze token accounts/);
});

test('safetyCheck: concentrated holders are Risky above 40%, a warning above 25%', () => {
  assert.equal(safetyCheck(healthyInput({ holdersSharePct: 55 })).verdict, 'Risky');
  assert.equal(safetyCheck(healthyInput({ holdersSharePct: 30 })).verdict, 'Be careful');
  assert.equal(safetyCheck(healthyInput({ holdersSharePct: 25 })).verdict, 'Safe');
});

test('safetyCheck: thin liquidity is Risky below $25K, a warning below $100K', () => {
  assert.equal(safetyCheck(healthyInput({ liquidityUsd: 10_000 })).verdict, 'Risky');
  assert.equal(safetyCheck(healthyInput({ liquidityUsd: 50_000 })).verdict, 'Be careful');
  assert.equal(safetyCheck(healthyInput({ liquidityUsd: 100_000 })).verdict, 'Safe');
});

test('safetyCheck: a pool under a day old is a warning, over a week is fine', () => {
  assert.equal(safetyCheck(healthyInput({ poolAgeHours: 10 })).verdict, 'Be careful');
  assert.equal(safetyCheck(healthyInput({ poolAgeHours: 72 })).verdict, 'Be careful');
  assert.equal(safetyCheck(healthyInput({ poolAgeHours: 200 })).verdict, 'Safe');
});

test('safetyCheck: unreadable mint means Be careful, never Safe', () => {
  const out = safetyCheck(healthyInput({ mint: null }));
  assert.equal(out.verdict, 'Be careful');
  assert.equal(out.checks.find((c) => c.id === 'mint').status, 'unknown');
  assert.equal(out.checks.find((c) => c.id === 'freeze').status, 'unknown');
  assert.match(out.reason, /couldn't check/);
});

test('safetyCheck: missing holder data alone does not block Safe', () => {
  const out = safetyCheck(healthyInput({ holdersSharePct: null }));
  assert.equal(out.verdict, 'Safe');
  assert.equal(out.checks.find((c) => c.id === 'holders').status, 'unknown');
});

test('safetyCheck: nothing at all returns Be careful (mint powers unverified)', () => {
  const out = safetyCheck({});
  assert.equal(out.verdict, 'Be careful');
  assert.equal(out.checks.length, 5);
});

test('safetyCheck: no trading-signal language in any verdict or reason', () => {
  const cases = [
    healthyInput(),
    healthyInput({ mint: parseMintAccount(mintBuffer({ mintAuth: AUTH_A }).toString('base64'), SPL_TOKEN_PROGRAM) }),
    healthyInput({ holdersSharePct: 55, liquidityUsd: 5_000 }),
    {},
  ];
  for (const c of cases) {
    const out = safetyCheck(c);
    for (const check of out.checks) {
      assert.doesNotMatch(check.text, /\bBUY\b|\bSELL\b|backtest|PnL|win rate/i);
    }
    assert.doesNotMatch(out.reason, /\bBUY\b|\bSELL\b|backtest|PnL|win rate/i);
  }
});
