import assert from 'node:assert/strict';
import { test } from 'node:test';
import { base32Decode, base32Encode, codeAt, consumeRecoveryCode, generateRecoveryCodes, verifyCode } from '../src/totp.ts';

// RFC 6238 appendix B, SHA-1 secret "12345678901234567890"; the RFC lists 8 digits, authenticators show the last 6.
const SECRET = base32Encode(Buffer.from('12345678901234567890'));

test('codes match the RFC 6238 test vectors', () => {
  assert.equal(SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(codeAt(SECRET, Math.floor(59 / 30)), '287082');
  assert.equal(codeAt(SECRET, Math.floor(1111111109 / 30)), '081804');
  assert.equal(codeAt(SECRET, Math.floor(1234567890 / 30)), '005924');
  assert.equal(codeAt(SECRET, Math.floor(2000000000 / 30)), '279037');
});

test('base32 round-trips', () => {
  const bytes = Buffer.from([0, 1, 2, 250, 251, 255, 7]);
  assert.deepEqual(base32Decode(base32Encode(bytes)), bytes);
});

test('a code is accepted one step either side, and never twice', () => {
  const now = 1_700_000_000_000;
  const step = Math.floor(now / 30_000);
  assert.equal(verifyCode(SECRET, codeAt(SECRET, step - 1), null, now), step - 1);
  assert.equal(verifyCode(SECRET, codeAt(SECRET, step + 2), null, now), null);
  assert.equal(verifyCode(SECRET, codeAt(SECRET, step), step, now), null);
  assert.equal(verifyCode(SECRET, 'abcdef', null, now), null);
});

test('recovery codes are single-use and checked by hash', () => {
  const { codes, hashes } = generateRecoveryCodes(3);
  assert.ok(hashes.every(hash => !codes.includes(hash)));
  const remaining = consumeRecoveryCode(hashes, codes[1]!.toUpperCase());
  assert.equal(remaining?.length, 2);
  assert.equal(consumeRecoveryCode(remaining!, codes[1]!), null);
});
