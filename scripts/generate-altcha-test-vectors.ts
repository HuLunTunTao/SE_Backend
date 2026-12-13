/* eslint-disable no-console -- CLI 工具脚本,需向操作者输出生成结果到 stdout */
/**
 * Generates test vectors for the pure-JS ALTCHA PoW solver.
 *
 * All expected values are computed using Node.js crypto (ground truth).
 * The generated JSON is consumed by frontend unit tests.
 *
 * Usage: bun run scripts/generate-altcha-test-vectors.ts
 * Output: scripts/altcha-test-vectors.json
 */

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, pbkdf2Sync, createHmac } from 'node:crypto';

import { createChallenge, solveChallenge, type Challenge } from 'altcha-lib';
import { deriveKey } from 'altcha-lib/algorithms/pbkdf2';

// ── Crypto helpers (using Node.js as ground truth) ────────────────────

function hexToBuf(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error(`Odd hex length: ${hex.length}`);
  const buf = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    buf[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return buf;
}

function bufToHex(buf: Uint8Array): string {
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function sha256Node(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256Node(key: Uint8Array, data: Uint8Array): string {
  return createHmac('sha256', key).update(data).digest('hex');
}

function pbkdf2Sha256Node(pw: Uint8Array, salt: Uint8Array, iter: number, len: number): string {
  return bufToHex(new Uint8Array(pbkdf2Sync(pw, salt, iter, len, 'sha256')));
}

// ── Deterministic random replacement ──────────────────────────────────

let detCounter = 0;
function detGetRandomValues(buf: Uint8Array): Uint8Array {
  for (let i = 0; i < buf.length; i++) {
    detCounter = (detCounter * 1664525 + 1013904223) >>> 0;
    buf[i] = (detCounter >>> 24) & 0xff;
  }
  return buf;
}
const origGetRandomValues = crypto.getRandomValues.bind(crypto);
crypto.getRandomValues = detGetRandomValues as typeof crypto.getRandomValues;

// ── Types ─────────────────────────────────────────────────────────────

interface Sha256Vector {
  description: string;
  input_hex: string;
  expected_hex: string;
}
interface HmacSha256Vector {
  description: string;
  key_hex: string;
  data_hex: string;
  expected_hex: string;
}
interface Pbkdf2Sha256Vector {
  description: string;
  password_hex: string;
  salt_hex: string;
  iterations: number;
  keyLen: number;
  expected_hex: string;
}
interface AltchaSolveVector {
  description: string;
  cost: number;
  counter: number;
  keyLength: number;
  challenge: Challenge;
  expectedSolution: { counter: number; derivedKey: string } | null;
  intermediateKeys: { counter: number; derivedKeyHex: string }[];
}
interface TestVectors {
  sha256: Sha256Vector[];
  hmacSha256: HmacSha256Vector[];
  pbkdf2Sha256: Pbkdf2Sha256Vector[];
  altchaSolve: AltchaSolveVector[];
}

// ── SHA-256 test vectors ──────────────────────────────────────────────

const sha256Inputs: { desc: string; hex: string }[] = [
  { desc: 'empty string', hex: '' },
  { desc: '"abc" (one block)', hex: '616263' },
  {
    desc: '"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq" (two blocks)',
    hex: '6162636462636465636465666465666765666768666768696768696a68696a6b696a6b6c6a6b6c6d6b6c6d6e6c6d6e6f6d6e6f706e6f7071',
  },
  { desc: 'exactly 55 bytes', hex: '00'.repeat(55) },
  { desc: 'exactly 56 bytes', hex: '00'.repeat(56) },
  { desc: 'exactly 63 bytes', hex: '00'.repeat(63) },
  { desc: 'exactly 64 bytes (one full block)', hex: '00'.repeat(64) },
  { desc: 'exactly 65 bytes', hex: '00'.repeat(65) },
];

const sha256Vectors: Sha256Vector[] = sha256Inputs.map((v) => ({
  description: v.desc,
  input_hex: v.hex,
  expected_hex: sha256Node(hexToBuf(v.hex)),
}));

// ── RFC 4231 HMAC-SHA256 test vectors ─────────────────────────────────

interface HmacInput {
  desc: string;
  key: string;
  data: string;
  truncate?: number;
}
const hmacInputs: HmacInput[] = [
  {
    desc: 'RFC 4231 TC1: key<block, data="Hi There"',
    key: '0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b',
    data: '4869205468657265',
  },
  {
    desc: 'RFC 4231 TC2: key="Jefe"',
    key: '4a656665',
    data: '7768617420646f2079612077616e7420666f72206e6f7468696e673f',
  },
  { desc: 'RFC 4231 TC3: key=AA*20, data=DD*50', key: 'aa'.repeat(20), data: 'dd'.repeat(50) },
  {
    desc: 'RFC 4231 TC4: key=01..19, data=CD*50',
    key: '0102030405060708090a0b0c0d0e0f10111213141516171819',
    data: 'cd'.repeat(50),
  },
  {
    desc: 'RFC 4231 TC5: truncated 128bit',
    key: '0c'.repeat(20),
    data: '546573742057697468205472756e636174696f6e',
    truncate: 16,
  },
  {
    desc: 'RFC 4231 TC6: key=AA*131 (>block)',
    key: 'aa'.repeat(131),
    data: '54657374205573696e67204c6172676572205468616e20426c6f636b2d53697a65204b6579202d2048617368204b6579204669727374',
  },
  {
    desc: 'RFC 4231 TC7: key=AA*131, large data',
    key: 'aa'.repeat(131),
    data: '5468697320697320612074657374207573696e672061206c6172676572207468616e20626c6f636b2d73697a65206b657920616e642061206c6172676572207468616e20626c6f636b2d73697a6520646174612e20546865206b6579206e6565647320746f20626520686173686564206265666f7265206265696e6720757365642062792074686520484d414320616c676f726974686d2e',
  },
];

const hmacSha256Vectors: HmacSha256Vector[] = hmacInputs.map((v) => {
  const full = hmacSha256Node(hexToBuf(v.key), hexToBuf(v.data));
  return {
    description: v.desc,
    key_hex: v.key,
    data_hex: v.data,
    expected_hex: v.truncate ? full.slice(0, v.truncate * 2) : full,
  };
});

// ── RFC 6070 PBKDF2-HMAC-SHA256 test vectors ──────────────────────────

interface Pbkdf2Input {
  desc: string;
  pw: string;
  salt: string;
  iter: number;
  len: number;
}
const pbkdf2Inputs: Pbkdf2Input[] = [
  {
    desc: 'password="password", salt="salt", c=1, dkLen=32',
    pw: '70617373776f7264',
    salt: '73616c74',
    iter: 1,
    len: 32,
  },
  {
    desc: 'password="password", salt="salt", c=2, dkLen=32',
    pw: '70617373776f7264',
    salt: '73616c74',
    iter: 2,
    len: 32,
  },
  {
    desc: 'password="password", salt="salt", c=4096, dkLen=32',
    pw: '70617373776f7264',
    salt: '73616c74',
    iter: 4096,
    len: 32,
  },
  {
    desc: 'passwordPASSWORDpassword, saltSALT..., c=4096, dkLen=40',
    pw: '70617373776f726450415353574f524470617373776f7264',
    salt: '73616c7453414c5473616c7453414c5473616c7453414c5473616c7453414c5473616c74',
    iter: 4096,
    len: 40,
  },
  {
    desc: 'pass\\0word, sa\\0lt, c=4096, dkLen=32',
    pw: '7061737300776f7264',
    salt: '7361006c74',
    iter: 4096,
    len: 32,
  },
  { desc: 'empty pw+salt, c=1, dkLen=32', pw: '', salt: '', iter: 1, len: 32 },
];

const pbkdf2Sha256Vectors: Pbkdf2Sha256Vector[] = pbkdf2Inputs.map((v) => ({
  description: v.desc,
  password_hex: v.pw,
  salt_hex: v.salt,
  iterations: v.iter,
  keyLen: v.len,
  expected_hex: pbkdf2Sha256Node(hexToBuf(v.pw), hexToBuf(v.salt), v.iter, v.len),
}));

// ── ALTCHA-specific solve vectors ─────────────────────────────────────

class PasswordBuf {
  private nonce: Uint8Array;
  private buf: Uint8Array;
  private dv: DataView;
  constructor(nonce: Uint8Array) {
    this.nonce = nonce;
    this.buf = new Uint8Array(nonce.length + 4);
    this.buf.set(nonce, 0);
    this.dv = new DataView(this.buf.buffer);
  }
  setCounter(n: number): Uint8Array {
    this.dv.setUint32(this.nonce.length, n, false);
    return this.buf;
  }
}

async function generateAltchaSolveVectors(): Promise<AltchaSolveVector[]> {
  const vectors: AltchaSolveVector[] = [];
  const configs = [
    { cost: 10, counter: 5, keyLength: 32, desc: 'cost=10, counter=5, keyLen=32' },
    { cost: 10, counter: 15, keyLength: 32, desc: 'cost=10, counter=15, keyLen=32' },
    { cost: 50, counter: 42, keyLength: 32, desc: 'cost=50, counter=42, keyLen=32' },
    {
      cost: 1000,
      counter: 250,
      keyLength: 32,
      desc: 'cost=1000, counter=250, keyLen=32 (production-scale cost)',
    },
    { cost: 10, counter: 3, keyLength: 16, desc: 'cost=10, counter=3, keyLen=16 (shorter key)' },
    {
      cost: 10,
      counter: 8,
      keyLength: 64,
      desc: 'cost=10, counter=8, keyLen=64 (longer key, multi-block)',
    },
  ];

  for (const config of configs) {
    detCounter = config.cost * 1000 + config.counter;

    const challenge = await createChallenge({
      algorithm: 'PBKDF2/SHA-256',
      cost: config.cost,
      counter: config.counter,
      keyLength: config.keyLength,
      counterMode: 'uint32',
      deriveKey,
      hmacSignatureSecret: 'test-hmac-signature-secret',
      hmacKeySignatureSecret: 'test-hmac-key-signature-secret',
      data: { session_id: 'test-session-1', purpose: 'interactive_test', user_id: '1' },
    });

    const nonceBuf = hexToBuf(challenge.parameters.nonce);
    const saltBuf = hexToBuf(challenge.parameters.salt);

    const intermediateKeys: AltchaSolveVector['intermediateKeys'] = [];
    for (const ck of [0, 1, 2, config.counter]) {
      const pw = new PasswordBuf(nonceBuf).setCounter(ck);
      const { derivedKey } = await deriveKey(challenge.parameters, saltBuf, pw);
      const dkBuf = Buffer.isBuffer(derivedKey) ? new Uint8Array(derivedKey) : derivedKey;
      intermediateKeys.push({ counter: ck, derivedKeyHex: bufToHex(dkBuf) });
    }

    // Verify keyPrefix
    const matchKey = intermediateKeys.find((k) => k.counter === config.counter)!;
    const expectedPrefix = matchKey.derivedKeyHex.slice(0, config.keyLength);
    if (expectedPrefix !== challenge.parameters.keyPrefix) {
      throw new Error(
        `keyPrefix mismatch: expected ${expectedPrefix}, got ${challenge.parameters.keyPrefix}`,
      );
    }

    const solution = await solveChallenge({ challenge, counterMode: 'uint32', deriveKey });

    vectors.push({
      description: config.desc,
      cost: config.cost,
      counter: config.counter,
      keyLength: config.keyLength,
      challenge: JSON.parse(JSON.stringify(challenge)) as Challenge,
      expectedSolution: solution
        ? { counter: solution.counter, derivedKey: solution.derivedKey }
        : null,
      intermediateKeys,
    });
  }
  return vectors;
}

// ── Main ──────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('Generating ALTCHA test vectors...');
  const altchaSolveVectors = await generateAltchaSolveVectors();

  const vectors: TestVectors = {
    sha256: sha256Vectors,
    hmacSha256: hmacSha256Vectors,
    pbkdf2Sha256: pbkdf2Sha256Vectors,
    altchaSolve: altchaSolveVectors,
  };

  const outputPath = resolve(import.meta.dirname ?? '.', 'altcha-test-vectors.json');
  writeFileSync(outputPath, JSON.stringify(vectors, null, 2), 'utf8');
  crypto.getRandomValues = origGetRandomValues;

  console.log(
    `Wrote ${vectors.sha256.length} SHA-256, ${vectors.hmacSha256.length} HMAC, ${vectors.pbkdf2Sha256.length} PBKDF2, ${vectors.altchaSolve.length} ALTCHA solve vectors`,
  );
}

main().catch((err) => {
  console.error('Failed:', err);
  crypto.getRandomValues = origGetRandomValues;
  process.exit(1);
});
