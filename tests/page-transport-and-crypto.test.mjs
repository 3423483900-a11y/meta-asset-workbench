import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  ContractTransportAdapter,
  PAGE_SESSION_OPERATIONS,
  RETIRED_DOC_IDS
} from '../extension/contract-adapter.mjs';
import { createEnvironment } from '../extension/environment.mjs';
import { WorkbenchSession, derivePersonalContext } from '../extension/session.mjs';
import {
  buildSanitizedDiagnosticsSummary,
  clearDiagnostics,
  getDiagnosticEvents
} from '../extension/session-diagnostics.mjs';
import {
  WWW_GRAPHQL_URL,
  createPageSessionTransport,
  extractPageAdminPermissionsPreload
} from '../extension/transports/page-session-transport.mjs';
import {
  createRememberedPasswordStore,
  encryptPasswordEnvelope,
  extractPasswordPublicKey,
  poly1305Tag,
  rememberedPasswordKey
} from '../extension/transports/password-envelope.mjs';

const readJSON = async file => JSON.parse(await readFile(new URL('../extension/' + file, import.meta.url), 'utf8'));

test.beforeEach(() => {
  clearDiagnostics();
});

function makeStorage(initial = {}) {
  const values = { ...initial };
  return {
    values,
    storageArea: {
      get: async key => ({ [key]: values[key] }),
      set: async entries => Object.assign(values, entries),
      setAccessLevel: async () => {},
      remove: async key => { delete values[key]; }
    }
  };
}

function makeMemoryLocalStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key: index => [...map.keys()][index] ?? null,
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key)
  };
}

function makeSessionStub(overrides = {}) {
  return {
    getCurrentUserId: async () => '10001',
    getSessionRevision: () => 1,
    getWebSession: async () => ({ ok: true, data: { eaai: 'EAAI_TEST', fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
    getEaabToken: async () => ({ ok: true, data: 'EAAB_TEST' }),
    getDtsgTokens: async () => ({ ok: true, data: { fbDtsg: 'DTSG_TEST', lsd: 'LSD_TEST' } }),
    invalidate: () => {},
    ...overrides
  };
}

// Helper for test-only NaCl crypto_box_seal_open using Node crypto primitives (X25519 + BLAKE2b + HSalsa20/XSalsa20)
function rotl32(v, s) {
  return ((v << s) | (v >>> (32 - s))) >>> 0;
}
function loadLe32(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function storeLe32(b, o, v) {
  b[o] = v & 0xff;
  b[o + 1] = (v >>> 8) & 0xff;
  b[o + 2] = (v >>> 16) & 0xff;
  b[o + 3] = (v >>> 24) & 0xff;
}
function hsalsa20Test(key, nonce16) {
  const sigma = Buffer.from('expand 32-byte k');
  const s = new Uint32Array(16);
  s[0] = loadLe32(sigma, 0);
  s[5] = loadLe32(sigma, 4);
  s[10] = loadLe32(sigma, 8);
  s[15] = loadLe32(sigma, 12);
  for (let i = 0; i < 4; i++) s[1 + i] = loadLe32(key, i * 4);
  for (let i = 0; i < 4; i++) s[11 + i] = loadLe32(key, 16 + i * 4);
  for (let i = 0; i < 4; i++) s[6 + i] = loadLe32(nonce16, i * 4);
  const x = new Uint32Array(s);
  for (let i = 0; i < 10; i++) {
    x[4] ^= rotl32((x[0] + x[12]) >>> 0, 7); x[8] ^= rotl32((x[4] + x[0]) >>> 0, 9);
    x[12] ^= rotl32((x[8] + x[4]) >>> 0, 13); x[0] ^= rotl32((x[12] + x[8]) >>> 0, 18);
    x[9] ^= rotl32((x[5] + x[1]) >>> 0, 7); x[13] ^= rotl32((x[9] + x[5]) >>> 0, 9);
    x[1] ^= rotl32((x[13] + x[9]) >>> 0, 13); x[5] ^= rotl32((x[1] + x[13]) >>> 0, 18);
    x[14] ^= rotl32((x[10] + x[6]) >>> 0, 7); x[2] ^= rotl32((x[14] + x[10]) >>> 0, 9);
    x[6] ^= rotl32((x[2] + x[14]) >>> 0, 13); x[10] ^= rotl32((x[6] + x[2]) >>> 0, 18);
    x[3] ^= rotl32((x[15] + x[11]) >>> 0, 7); x[7] ^= rotl32((x[3] + x[15]) >>> 0, 9);
    x[11] ^= rotl32((x[7] + x[3]) >>> 0, 13); x[15] ^= rotl32((x[11] + x[7]) >>> 0, 18);
    x[1] ^= rotl32((x[0] + x[3]) >>> 0, 7); x[2] ^= rotl32((x[1] + x[0]) >>> 0, 9);
    x[3] ^= rotl32((x[2] + x[1]) >>> 0, 13); x[0] ^= rotl32((x[3] + x[2]) >>> 0, 18);
    x[6] ^= rotl32((x[5] + x[4]) >>> 0, 7); x[7] ^= rotl32((x[6] + x[5]) >>> 0, 9);
    x[4] ^= rotl32((x[7] + x[6]) >>> 0, 13); x[5] ^= rotl32((x[4] + x[7]) >>> 0, 18);
    x[11] ^= rotl32((x[10] + x[9]) >>> 0, 7); x[8] ^= rotl32((x[11] + x[10]) >>> 0, 9);
    x[9] ^= rotl32((x[8] + x[11]) >>> 0, 13); x[10] ^= rotl32((x[9] + x[8]) >>> 0, 18);
    x[12] ^= rotl32((x[15] + x[14]) >>> 0, 7); x[13] ^= rotl32((x[12] + x[15]) >>> 0, 9);
    x[14] ^= rotl32((x[13] + x[12]) >>> 0, 13); x[15] ^= rotl32((x[14] + x[13]) >>> 0, 18);
  }
  const out = Buffer.alloc(32);
  [0, 5, 10, 15, 6, 7, 8, 9].forEach((idx, i) => storeLe32(out, i * 4, x[idx]));
  return out;
}
function salsaBlockTest(key, nonce8) {
  const sigma = Buffer.from('expand 32-byte k');
  const s = new Uint32Array(16);
  s[0] = loadLe32(sigma, 0); s[5] = loadLe32(sigma, 4); s[10] = loadLe32(sigma, 8); s[15] = loadLe32(sigma, 12);
  for (let i = 0; i < 4; i++) s[1 + i] = loadLe32(key, i * 4);
  for (let i = 0; i < 4; i++) s[11 + i] = loadLe32(key, 16 + i * 4);
  s[6] = loadLe32(nonce8, 0); s[7] = loadLe32(nonce8, 4);
  const x = new Uint32Array(s);
  for (let i = 0; i < 10; i++) {
    x[4] ^= rotl32((x[0] + x[12]) >>> 0, 7); x[8] ^= rotl32((x[4] + x[0]) >>> 0, 9);
    x[12] ^= rotl32((x[8] + x[4]) >>> 0, 13); x[0] ^= rotl32((x[12] + x[8]) >>> 0, 18);
    x[9] ^= rotl32((x[5] + x[1]) >>> 0, 7); x[13] ^= rotl32((x[9] + x[5]) >>> 0, 9);
    x[1] ^= rotl32((x[13] + x[9]) >>> 0, 13); x[5] ^= rotl32((x[1] + x[13]) >>> 0, 18);
    x[14] ^= rotl32((x[10] + x[6]) >>> 0, 7); x[2] ^= rotl32((x[14] + x[10]) >>> 0, 9);
    x[6] ^= rotl32((x[2] + x[14]) >>> 0, 13); x[10] ^= rotl32((x[6] + x[2]) >>> 0, 18);
    x[3] ^= rotl32((x[15] + x[11]) >>> 0, 7); x[7] ^= rotl32((x[3] + x[15]) >>> 0, 9);
    x[11] ^= rotl32((x[7] + x[3]) >>> 0, 13); x[15] ^= rotl32((x[11] + x[7]) >>> 0, 18);
    x[1] ^= rotl32((x[0] + x[3]) >>> 0, 7); x[2] ^= rotl32((x[1] + x[0]) >>> 0, 9);
    x[3] ^= rotl32((x[2] + x[1]) >>> 0, 13); x[0] ^= rotl32((x[3] + x[2]) >>> 0, 18);
    x[6] ^= rotl32((x[5] + x[4]) >>> 0, 7); x[7] ^= rotl32((x[6] + x[5]) >>> 0, 9);
    x[4] ^= rotl32((x[7] + x[6]) >>> 0, 13); x[5] ^= rotl32((x[4] + x[7]) >>> 0, 18);
    x[11] ^= rotl32((x[10] + x[9]) >>> 0, 7); x[8] ^= rotl32((x[11] + x[10]) >>> 0, 9);
    x[9] ^= rotl32((x[8] + x[11]) >>> 0, 13); x[10] ^= rotl32((x[9] + x[8]) >>> 0, 18);
    x[12] ^= rotl32((x[15] + x[14]) >>> 0, 7); x[13] ^= rotl32((x[12] + x[15]) >>> 0, 9);
    x[14] ^= rotl32((x[13] + x[12]) >>> 0, 13); x[15] ^= rotl32((x[14] + x[13]) >>> 0, 18);
  }
  const out = Buffer.alloc(64);
  for (let i = 0; i < 16; i++) storeLe32(out, i * 4, (x[i] + s[i]) >>> 0);
  return out;
}

function blake2bTest(input, outLen = 24) {
  const IV = [
    0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
    0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n
  ];
  const SIGMA = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
    [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
    [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
    [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
    [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3]
  ];
  const MASK = 0xffffffffffffffffn;
  const rotr = (v, n) => ((v >> BigInt(n)) | (v << BigInt(64 - n))) & MASK;
  const h = [...IV];
  h[0] ^= 0x01010000n ^ BigInt(outLen);
  const block = Buffer.alloc(128);
  Buffer.from(input).copy(block);
  const m = Array.from({ length: 16 }, (_, i) => block.readBigUInt64LE(i * 8));
  const v = [...h, ...IV];
  v[12] ^= BigInt(input.length);
  v[14] ^= MASK;
  const g = (a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) & MASK; v[d] = rotr(v[d] ^ v[a], 32);
    v[c] = (v[c] + v[d]) & MASK; v[b] = rotr(v[b] ^ v[c], 24);
    v[a] = (v[a] + v[b] + y) & MASK; v[d] = rotr(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) & MASK; v[b] = rotr(v[b] ^ v[c], 63);
  };
  for (let r = 0; r < 12; r++) {
    const s = SIGMA[r];
    g(0, 4, 8, 12, m[s[0]], m[s[1]]); g(1, 5, 9, 13, m[s[2]], m[s[3]]);
    g(2, 6, 10, 14, m[s[4]], m[s[5]]); g(3, 7, 11, 15, m[s[6]], m[s[7]]);
    g(0, 5, 10, 15, m[s[8]], m[s[9]]); g(1, 6, 11, 12, m[s[10]], m[s[11]]);
    g(2, 7, 8, 13, m[s[12]], m[s[13]]); g(3, 4, 9, 14, m[s[14]], m[s[15]]);
  }
  for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
  const full = Buffer.alloc(64);
  for (let i = 0; i < 8; i++) full.writeBigUInt64LE(h[i], i * 8);
  return full.subarray(0, outLen);
}

function poly1305Ref(key32, message) {
  const POLY1305_PRIME = (1n << 130n) - 5n;
  const rBuf = Buffer.from(key32.subarray(0, 16));
  rBuf[3] &= 15; rBuf[7] &= 15; rBuf[11] &= 15; rBuf[15] &= 15;
  rBuf[4] &= 252; rBuf[8] &= 252; rBuf[12] &= 252;
  const leToBig = buf => {
    let v = 0n;
    for (let i = buf.length - 1; i >= 0; i--) v = (v << 8n) | BigInt(buf[i]);
    return v;
  };
  const r = leToBig(rBuf);
  const s = leToBig(key32.subarray(16, 32));
  let acc = 0n;
  for (let offset = 0; offset < message.length; offset += 16) {
    const chunk = message.subarray(offset, Math.min(message.length, offset + 16));
    const n = leToBig(chunk) + (1n << BigInt(chunk.length * 8));
    acc = ((acc + n) * r) % POLY1305_PRIME;
  }
  let mac = (acc + s) & ((1n << 128n) - 1n);
  const out = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) {
    out[i] = Number(mac & 0xffn);
    mac >>= 8n;
  }
  return out;
}

function decryptPwdBrowserEnvelope(envelope, recipientPrivateKeyObj, recipientPubBytes) {
  const parts = envelope.split(':');
  assert.equal(parts[0], '#PWD_BROWSER');
  assert.equal(parts[1], '5');
  const ts = parts[2];
  const raw = Buffer.from(parts[3], 'base64');
  const version = raw[0];
  const keyId = raw[1];
  const sealedLen = raw[2] | (raw[3] << 8);
  assert.equal(version, 1);
  assert.equal(sealedLen, 80);

  const sealed = raw.subarray(4, 4 + sealedLen);
  const gcmTag = raw.subarray(4 + sealedLen, 4 + sealedLen + 16);
  const gcmCiphertext = raw.subarray(4 + sealedLen + 16);

  const epk = sealed.subarray(0, 32);
  const actualTag = sealed.subarray(32, 48);
  const boxCiphertext = sealed.subarray(48, 80);

  const epkKeyObj = crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), epk]),
    format: 'der',
    type: 'spki'
  });
  const shared = crypto.diffieHellman({ privateKey: recipientPrivateKeyObj, publicKey: epkKeyObj });
  const beforeNm = hsalsa20Test(shared, Buffer.alloc(16));
  const nonceInput = Buffer.concat([epk, recipientPubBytes]);
  assert.deepEqual(blake2bTest(nonceInput, 64), crypto.createHash('blake2b512').update(nonceInput).digest());
  const nonce = blake2bTest(nonceInput, 24);
  const subKey = hsalsa20Test(beforeNm, nonce.subarray(0, 16));
  const ks = salsaBlockTest(subKey, nonce.subarray(16, 24));
  const expectedTag = poly1305Ref(ks.subarray(0, 32), boxCiphertext);
  if (!crypto.timingSafeEqual(expectedTag, actualTag)) {
    throw new Error('Poly1305 MAC verification failed');
  }
  const aesKey = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) aesKey[i] = boxCiphertext[i] ^ ks[32 + i];

  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, Buffer.alloc(12));
  decipher.setAAD(Buffer.from(ts, 'utf8'));
  decipher.setAuthTag(gcmTag);
  const plaintext = Buffer.concat([decipher.update(gcmCiphertext), decipher.final()]).toString('utf8');
  return { keyId, ts, plaintext };
}

test('RETIRED_DOC_IDS 拦截 7549643858456643，session-contracts.json 启用全部已验活主页契约（含移除个人管理员与合作 BM）', async () => {
  assert.equal(RETIRED_DOC_IDS.has('7549643858456643'), true);
  assert.equal(PAGE_SESSION_OPERATIONS.size, 10);

  const contracts = await readJSON('config/session-contracts.json');
  assert.equal(contracts.reads.listPages.strategy, 'graph');
  assert.equal(contracts.reads.listPages.apiVersion, 'v18.0');
  assert.deepEqual(contracts.reads.listPages.path, ['me', 'accounts']);
  assert.equal(contracts.reads.listPages.token, 'EAAI');
  assert.deepEqual(contracts.reads.listPages.fallbackTokens, ['EAAB']);

  assert.equal(contracts.reads.readPageAdminPermissions.strategy, 'ssr-preload');
  assert.equal(contracts.reads.readPageAdminPermissions.apiVersion, 'v18.0');
  assert.deepEqual(contracts.reads.readPageAdminPermissions.path, ['settings']);

  const unlockedReadOps = ['listPages', 'readPageAdsEligibility', 'readPageAdminPermissions', 'resolvePageTargetUser'];
  const unlockedWriteOps = [
    'switchPageProfile',
    'reauthPagePassword',
    'invitePagePersonalAdmin',
    'cancelPageAdminInvite',
    'removePagePersonalAdmin',
    'removePagePartnerBm'
  ];
  for (const op of unlockedReadOps) {
    assert.equal(PAGE_SESSION_OPERATIONS.has(op), true);
    assert.equal(Object.hasOwn(contracts.reads, op), true);
  }
  for (const op of unlockedWriteOps) {
    assert.equal(PAGE_SESSION_OPERATIONS.has(op), true);
    assert.equal(Object.hasOwn(contracts.writes, op), true);
  }

  const adapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: contracts.reads },
    writes: { version: 1, operations: contracts.writes },
    transport: async () => assert.fail('unconfigured page write must not reach transport')
  });

  for (const op of [...unlockedReadOps, ...unlockedWriteOps]) {
    assert.equal(adapter.availability(op).ok, true);
  }

  const retiredAdapter = new ContractTransportAdapter({
    mode: 'live',
    reads: { version: 1, operations: {} },
    writes: {
      version: 1,
      operations: {
        invitePagePersonalAdmin: {
          channel: 'browser-session',
          operation: 'invitePagePersonalAdmin',
          apiVersion: 'v18.0',
          method: 'POST',
          strategy: 'graphql',
          path: [],
          graphql: { friendlyName: 'CometProfilePlusAdminPermissionsRootQuery', docId: '7549643858456643' },
          constants: { grantFullControl: true, scale: 2 }
        }
      }
    },
    transport: async () => assert.fail('retired docId must be blocked')
  });
  assert.equal(retiredAdapter.availability('invitePagePersonalAdmin').code, 'CONTRACT_UNCONFIGURED');
});

test('encryptPasswordEnvelope 无 Cookie 拉取公钥、WebCrypto 密封往返可解、清零明文/密钥缓冲及记住密码隔离存储', async () => {
  const { publicKey: pubKeyObj, privateKey: privKeyObj } = crypto.generateKeyPairSync('x25519');
  const spki = pubKeyObj.export({ format: 'der', type: 'spki' });
  const rawPubBytes = spki.subarray(spki.length - 32);
  const pubHex = rawPubBytes.toString('hex');

  const extracted = extractPasswordPublicKey(`<html><script>{"pubKey":{"publicKey":"${pubHex}","keyId":42}}</script></html>`);
  assert.deepEqual(extracted, { publicKey: pubHex, keyId: 42 });

  const fetchCalls = [];
  const sampleSecret = 'TestPass_#2026!';
  const trackedArrays = [];
  const origGetRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto);
  const trackedCrypto = {
    subtle: globalThis.crypto.subtle,
    getRandomValues(arr) {
      trackedArrays.push(arr);
      return origGetRandomValues(arr);
    }
  };

  const encRes = await encryptPasswordEnvelope(sampleSecret, {
    now: () => 1764500000 * 1000,
    cryptoImpl: trackedCrypto,
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      return new Response(`<script>{"pubKey":{"publicKey":"${pubHex}","keyId":42}}</script>`, { status: 200 });
    }
  });

  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].init.credentials, 'omit');
  assert.equal(encRes.ok, true);
  assert.match(encRes.data.envelope, /^#PWD_BROWSER:5:1764500000:[A-Za-z0-9+/=]+$/);

  const decrypted = decryptPwdBrowserEnvelope(encRes.data.envelope, privKeyObj, rawPubBytes);
  assert.equal(decrypted.keyId, 42);
  assert.equal(decrypted.ts, '1764500000');
  assert.equal(decrypted.plaintext, sampleSecret);

  // Every temporary random key buffer (AES key + ephemeral X25519 secret) must be zeroed.
  assert.ok(trackedArrays.length >= 2);
  for (const arr of trackedArrays) {
    assert.equal(arr.every(byte => byte === 0), true);
  }

  // Even if subtle.encrypt throws, random key buffers are still zeroed.
  const failArrays = [];
  const failRes = await encryptPasswordEnvelope(sampleSecret, {
    publicKey: pubHex,
    keyId: 42,
    cryptoImpl: {
      getRandomValues(arr) {
        failArrays.push(arr);
        return origGetRandomValues(arr);
      },
      subtle: {
        importKey: async () => ({}),
        encrypt: async () => { throw new Error('boom'); }
      }
    }
  });
  assert.equal(failRes.ok, false);
  assert.equal(failRes.code, 'CRYPTO_FAILED');
  assert.equal(failArrays.every(arr => arr.every(byte => byte === 0)), true);

  // Remembered password store: private key isolation, load/save/clear, and storage failure fail-closed
  assert.equal(rememberedPasswordKey('10001'), 'page.auth.remembered-password.v1.10001');
  assert.equal(rememberedPasswordKey('invalid'), null);

  const { storageArea, values } = makeStorage();
  const storeA = createRememberedPasswordStore({ storageArea, accountId: '10001' });
  const storeB = createRememberedPasswordStore({ storageArea, accountId: '10002' });

  assert.deepEqual((await storeA.load()).data, { hasPassword: false, password: null, updatedAt: null });
  assert.equal((await storeA.save(sampleSecret)).ok, true);
  assert.deepEqual(Object.keys(values), ['page.auth.remembered-password.v1.10001']);
  assert.equal((await storeA.load()).data.password, sampleSecret);
  assert.equal((await storeB.load()).data.hasPassword, false);

  assert.equal((await storeA.clear()).ok, true);
  assert.equal((await storeA.load()).data.hasPassword, false);

  const brokenStore = createRememberedPasswordStore({
    storageArea: { get: async () => { throw new Error('io'); } },
    accountId: '10001'
  });
  assert.equal((await brokenStore.load()).code, 'CONFIG_UNAVAILABLE');
});

test('RFC 8439 Section 2.5.2 Poly1305 标准测试向量与信封篡改 1-bit 拒绝校验', async () => {
  const rfcKey = Buffer.from('85d6be7857556d337f4452fe42d506a80103808afb0db2fd4abff6af4149f51b', 'hex');
  const rfcMsg = Buffer.from('Cryptographic Forum Research Group', 'ascii');
  const expectedHex = 'a8061dc1305136c6c22b8baf0c0127a9';

  const actualTag = Buffer.from(poly1305Tag(rfcKey, rfcMsg));
  const refTag = poly1305Ref(rfcKey, rfcMsg);
  assert.equal(actualTag.toString('hex'), expectedHex);
  assert.equal(refTag.toString('hex'), expectedHex);

  const { publicKey: pubKeyObj, privateKey: privKeyObj } = crypto.generateKeyPairSync('x25519');
  const spki = pubKeyObj.export({ format: 'der', type: 'spki' });
  const rawPubBytes = spki.subarray(spki.length - 32);
  const pubHex = rawPubBytes.toString('hex');

  const encRes = await encryptPasswordEnvelope('VectorCheck_2026!', {
    publicKey: pubHex,
    keyId: 77,
    timestamp: 1764500001
  });
  assert.equal(encRes.ok, true);
  assert.equal(decryptPwdBrowserEnvelope(encRes.data.envelope, privKeyObj, rawPubBytes).plaintext, 'VectorCheck_2026!');

  const flipSealedBit = (envelope, sealedOffset) => {
    const parts = envelope.split(':');
    const buf = Buffer.from(parts[3], 'base64');
    buf[4 + sealedOffset] ^= 0x01;
    parts[3] = buf.toString('base64');
    return parts.join(':');
  };

  assert.throws(
    () => decryptPwdBrowserEnvelope(flipSealedBit(encRes.data.envelope, 32), privKeyObj, rawPubBytes),
    /Poly1305 MAC/
  );
  assert.throws(
    () => decryptPwdBrowserEnvelope(flipSealedBit(encRes.data.envelope, 48), privKeyObj, rawPubBytes),
    /Poly1305 MAC/
  );
});

test('listPages 完整游标分页 (>200 条)、立即剥离 access_token、支持过滤与异常分页 fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };
  const secretPageToken = 'PAGE_TOKEN_MUST_BE_STRIPPED';

  const makeRows = (start, count) =>
    Array.from({ length: count }, (_, idx) => {
      const n = start + idx;
      return {
        id: String(700000 + n),
        additional_profile_id: String(800000 + n),
        name: `Page ${n}`,
        access_token: `${secretPageToken}_${n}`,
        business: { id: n % 2 === 0 ? '20001' : '20002', name: n % 2 === 0 ? 'BM1' : 'BM2' },
        tasks: ['MANAGE', 'CREATE_CONTENT'],
        is_published: true
      };
    });

  let callCount = 0;
  const transport = createPageSessionTransport({
    sessionProvider: makeSessionStub({
      getWebSession: async () => ({ ok: false, code: 'AUTH_MISSING', message: 'no eaai' })
    }),
    fetchImpl: async (url, init) => {
      const u = new URL(String(url));
      assert.equal(u.pathname, '/v18.0/me/accounts');
      assert.equal(init.body.get('access_token'), 'EAAB_TEST');
      callCount += 1;
      if (callCount === 1) {
        return Response.json({
          data: makeRows(0, 100),
          paging: { next: 'https://adsmanager-graph.facebook.com/v18.0/me/accounts?after=cur_p2', cursors: { after: 'cur_p2' } }
        });
      }
      if (callCount === 2) {
        assert.equal(init.body.get('after'), 'cur_p2');
        return Response.json({
          data: makeRows(100, 100),
          paging: { next: 'https://adsmanager-graph.facebook.com/v18.0/me/accounts?after=cur_p3', cursors: { after: 'cur_p3' } }
        });
      }
      assert.equal(init.body.get('after'), 'cur_p3');
      return Response.json({
        data: makeRows(200, 75),
        paging: { cursors: { after: 'cur_p3' } }
      });
    }
  });

  const allRes = await transport({
    operation: 'listPages',
    input: {},
    context: personalCtx,
    contract: contracts.reads.listPages
  });
  assert.equal(allRes.ok, true);
  assert.equal(allRes.data.complete, true);
  assert.equal(allRes.data.pageCount, 3);
  assert.equal(allRes.data.items.length, 275);
  assert.equal(allRes.data.items[0].pageInternalId, '700000');
  assert.equal(allRes.data.items[0].profileId, '800000');
  assert.equal(JSON.stringify(allRes.data).includes(secretPageToken), false);
  assert.equal(Object.hasOwn(allRes.data.items[0], 'access_token'), false);

  callCount = 0;
  const filteredRes = await transport({
    operation: 'listPages',
    input: { pageIds: ['800002', '700005'], bmIds: ['20001'] },
    context: personalCtx,
    contract: contracts.reads.listPages
  });
  assert.equal(filteredRes.ok, true);
  assert.deepEqual(filteredRes.data.items.map(p => p.pageInternalId), ['700002']);

  // Loop cursor / malformed paging fails closed
  const loopTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () => Response.json({
      data: makeRows(0, 1),
      paging: { next: 'https://adsmanager-graph.facebook.com/v18.0/me/accounts?after=same', cursors: { after: 'same' } }
    })
  });
  let step = 0;
  const loop2 = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () => {
      step += 1;
      return Response.json({
        data: makeRows(step, 1),
        paging: { next: 'https://adsmanager-graph.facebook.com/v18.0/me/accounts?after=same', cursors: { after: 'same' } }
      });
    }
  });
  const loopRes = await loop2({
    operation: 'listPages',
    input: {},
    context: personalCtx,
    contract: contracts.reads.listPages
  });
  assert.equal(loopRes.ok, false);
  assert.equal(loopRes.code, 'READ_FAILED');

  const badPagingTransport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async () => Response.json({ data: [], page_info: { has_next_page: 'yes' } })
  });
  const badRes = await badPagingTransport({
    operation: 'listPages',
    input: {},
    context: personalCtx,
    contract: contracts.reads.listPages
  });
  assert.equal(badRes.ok, false);
  assert.equal(badRes.code, 'READ_FAILED');
  void loopTransport;
});

test('readPageAdminPermissions DSH-3 SSR preload 解析、双轨 ID 分列、按 ID 合并去重与四处 page_info fail-closed', async () => {
  const contracts = await readJSON('config/session-contracts.json');
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };

  const buildPreloadHtml = (overrides = {}) => {
    const actor = {
      id: '99001',
      name: 'Test Page',
      profile_business_id: '880001',
      user_category_with_admins_or_limited_access_roles: 'FULL_CONTROL',
      delegate_page: {
        pageID: '770001',
        pageName: 'Test Page',
        owner_business: null,
        agency_businesses_with_permitted_tasks: [
          {
            business: { id: '20001', name: 'Partner BM' },
            permitted_task_names: ['MANAGE', 'ADVERTISE']
          }
        ],
        pending_agency_business_requests: {
          count: 1,
          edges: [],
          page_info: overrides.pendingAgency ?? { end_cursor: null, has_next_page: false }
        }
      },
      additional_profile_owning_business: { id: '20009', name: 'Owner BM' },
      core_app_direct_admins_and_invites: {
        edges: [
          {
            cursor: 'c1',
            node: {
              __typename: 'AdditionalProfileCoreAppAdminInfo',
              admin_or_invitee_id: '10001',
              admin_type: 'FULL_CONTROL',
              is_visible_admin: true,
              is_current_viewer: true,
              is_pending_removal: false,
              can_viewer_remove_admin: false,
              permissions: ['MANAGE', 'ADVERTISE']
            }
          },
          {
            cursor: 'c2',
            node: {
              __typename: 'AdditionalProfileCoreAppAdminInfo',
              admin_or_invitee_id: '10002',
              admin_type: 'FULL_CONTROL',
              is_visible_admin: true,
              is_current_viewer: false,
              is_pending_removal: true,
              can_viewer_remove_admin: true,
              permissions: ['MANAGE']
            }
          }
        ],
        page_info: overrides.direct ?? { end_cursor: 'c2', has_next_page: false }
      },
      core_app_admins_for_additional_profile: {
        edges: [
          // Intentionally reversed order + an extra admin only in additional_profile
          {
            node: {
              user: { id: '10003', name: 'Admin Three' },
              permissions: ['CREATE_CONTENT']
            }
          },
          {
            node: {
              user: { id: '10002', name: 'Admin Two' },
              permissions: ['MANAGE']
            }
          },
          {
            node: {
              user: { id: '10001', name: 'Admin One' },
              permissions: ['MANAGE', 'ADVERTISE']
            }
          }
        ]
      },
      full_control_users: {
        edges: [],
        page_info: overrides.fullControl ?? { end_cursor: null, has_next_page: false }
      },
      partial_access_users: {
        edges: [],
        page_info: overrides.partialAccess ?? { end_cursor: null, has_next_page: false }
      },
      outgoing_core_app_admin_invites: [
        {
          node: {
            invitee_id: '10004',
            invitee: { id: '10004', name: 'Pending User' },
            permissions: ['MANAGE']
          }
        }
      ],
      outgoing_limited_access_role_admin_invites: [],
      pending_admin_change: null
    };

    const payload = {
      require: [[
        'RelayPrefetchedStreamCache',
        'next',
        [],
        [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [], { __bbox: { result: { data: { viewer: { actor } } } } }]] } }]
      ]]
    };
    return `<!doctype html><html><script type="application/json">${JSON.stringify(payload)}</script></html>`;
  };

  assert.ok(extractPageAdminPermissionsPreload(buildPreloadHtml()));

  let htmlVariant = buildPreloadHtml();
  const transport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    fetchImpl: async url => {
      const u = new URL(String(url));
      assert.equal(u.pathname, '/settings/');
      assert.equal(u.searchParams.get('tab'), 'profile_access');
      return new Response(htmlVariant, { status: 200 });
    }
  });

  const okRes = await transport({
    operation: 'readPageAdminPermissions',
    input: { profileId: '880001', pageInternalId: '770001' },
    context: personalCtx,
    contract: contracts.reads.readPageAdminPermissions
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.data.complete, true);
  assert.equal(okRes.data.profileId, '880001');
  assert.equal(okRes.data.profile_business_id, '880001');
  assert.equal(okRes.data.pageInternalId, '770001');
  assert.equal(okRes.data.delegatePageId, '770001');
  assert.equal(okRes.data.admins.length, 3);
  assert.deepEqual(okRes.data.admins.map(a => a.id), ['10001', '10002', '10003']);
  assert.equal(okRes.data.admins[0].name, 'Admin One');
  assert.equal(okRes.data.admins[1].name, 'Admin Two');
  assert.equal(okRes.data.admins[1].isPendingRemoval, true);
  assert.equal(okRes.data.pendingInvites.length, 1);
  assert.equal(okRes.data.pendingInvites[0].inviteId, null);
  assert.equal(okRes.data.pendingInvites[0].cancellable, false);
  assert.equal(okRes.data.partnerBms[0].id, '20001');
  assert.equal(okRes.data.owningBusiness.id, '20009');

  // Any of the 4 page_info having has_next_page !== false must produce complete: false
  for (const key of ['direct', 'fullControl', 'partialAccess', 'pendingAgency']) {
    htmlVariant = buildPreloadHtml({ [key]: { end_cursor: 'cur_more', has_next_page: true } });
    const partialRes = await transport({
      operation: 'readPageAdminPermissions',
      input: {},
      context: personalCtx,
      contract: contracts.reads.readPageAdminPermissions
    });
    assert.equal(partialRes.ok, true);
    assert.equal(partialRes.data.complete, false);
  }
});

test('6 项合成写/辅助读处理器、is_invite_sent 严格判定、2136001 熔断、无裸 throw 与脱敏诊断零泄露', async () => {
  const personalCtx = { mode: 'live', accountId: '10001', bmId: 'PERSONAL' };
  const passwordCanary = 'SuperSecretPass_99!';
  const syntheticEnvelope = `#PWD_BROWSER:5:1764500000:SYNTH_CIPHER_CANARY`;

  const syntheticContracts = {
    resolvePageTargetUser: {
      channel: 'browser-session',
      operation: 'resolvePageTargetUser',
      apiVersion: 'v18.0',
      method: 'GET',
      strategy: 'graphql',
      path: ['api', 'graphql'],
      graphql: { friendlyName: 'SynthResolveUserQuery', docId: '990000001' }
    },
    switchPageProfile: {
      channel: 'browser-session',
      operation: 'switchPageProfile',
      apiVersion: 'v18.0',
      method: 'POST',
      strategy: 'graphql',
      path: ['api', 'graphql'],
      graphql: { friendlyName: 'SynthSwitchProfileMutation', docId: '990000002' }
    },
    reauthPagePassword: {
      channel: 'browser-session',
      operation: 'reauthPagePassword',
      apiVersion: 'v18.0',
      method: 'POST',
      strategy: 'graphql',
      path: ['api', 'graphql'],
      graphql: { friendlyName: 'SynthReauthMutation', docId: '990000003' }
    },
    invitePagePersonalAdmin: {
      channel: 'browser-session',
      operation: 'invitePagePersonalAdmin',
      apiVersion: 'v18.0',
      method: 'POST',
      strategy: 'graphql',
      path: ['api', 'graphql'],
      graphql: { friendlyName: 'SynthInviteAdminMutation', docId: '990000004' }
    },
    cancelPageAdminInvite: {
      channel: 'browser-session',
      operation: 'cancelPageAdminInvite',
      apiVersion: 'v18.0',
      method: 'POST',
      strategy: 'graphql',
      path: ['api', 'graphql'],
      graphql: { friendlyName: 'SynthCancelInviteMutation', docId: '990000005' }
    },
    removePagePersonalAdmin: {
      channel: 'browser-session',
      operation: 'removePagePersonalAdmin',
      apiVersion: 'v18.0',
      method: 'POST',
      strategy: 'graphql',
      path: ['api', 'graphql'],
      graphql: { friendlyName: 'SynthRemoveAdminMutation', docId: '990000006' }
    }
  };

  let reauthResult = true;
  let inviteSentValue = true;
  let forceThrow = false;
  let force2136001 = false;

  const transport = createPageSessionTransport({
    sessionProvider: makeSessionStub(),
    encryptPassword: async () => ({
      ok: true,
      data: { envelope: syntheticEnvelope, timestamp: '1764500000', keyId: 42, version: 5 }
    }),
    fetchImpl: async (url, init) => {
      assert.equal(String(url), WWW_GRAPHQL_URL);
      if (forceThrow) throw new TypeError('network down');
      if (force2136001) {
        return Response.json({
          errors: [{ code: 2136001, challenge_type: 'reauth', message: passwordCanary }]
        });
      }
      const friendlyName = init.body.get('fb_api_req_friendly_name');
      if (friendlyName === 'SynthResolveUserQuery') {
        return Response.json({ data: { user: { id: '50001', name: 'Target Person' } } });
      }
      if (friendlyName === 'SynthSwitchProfileMutation') {
        return Response.json({ data: { is_switched: true } });
      }
      if (friendlyName === 'SynthReauthMutation') {
        const vars = JSON.parse(init.body.get('variables'));
        assert.equal(vars.input.password?.sensitive_string_value, syntheticEnvelope);
        return Response.json({ data: { reauth_is_successful: reauthResult } });
      }
      if (friendlyName === 'SynthInviteAdminMutation') {
        return Response.json({ data: { page_admin_invite: { is_invite_sent: inviteSentValue } } });
      }
      if (friendlyName === 'SynthCancelInviteMutation') {
        return Response.json({ data: { is_invite_cancelled: true } });
      }
      if (friendlyName === 'SynthRemoveAdminMutation') {
        return Response.json({ data: { is_admin_removed: true } });
      }
      return Response.json({});
    }
  });

  const resolved = await transport({
    operation: 'resolvePageTargetUser',
    input: { target: 'https://www.facebook.com/target.person' },
    context: personalCtx,
    contract: syntheticContracts.resolvePageTargetUser
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.data.userId, '50001');

  const switched = await transport({
    operation: 'switchPageProfile',
    input: { profileId: '880001' },
    context: personalCtx,
    contract: syntheticContracts.switchPageProfile
  });
  assert.equal(switched.ok, true);

  const reauthOk = await transport({
    operation: 'reauthPagePassword',
    input: { profileId: '880001', password: passwordCanary },
    context: personalCtx,
    contract: syntheticContracts.reauthPagePassword
  });
  assert.equal(reauthOk.ok, true);
  assert.equal(reauthOk.data.reauthIsSuccessful, true);

  reauthResult = false;
  const reauthFail = await transport({
    operation: 'reauthPagePassword',
    input: { profileId: '880001', password: passwordCanary },
    context: personalCtx,
    contract: syntheticContracts.reauthPagePassword
  });
  assert.equal(reauthFail.ok, false);
  assert.equal(reauthFail.code, 'REAUTH_FAILED');

  const inviteOk = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001' },
    context: personalCtx,
    contract: syntheticContracts.invitePagePersonalAdmin
  });
  assert.equal(inviteOk.ok, true);
  assert.equal(inviteOk.data.isInviteSent, true);

  // HTTP 200 without is_invite_sent === true must NEVER fabricate success
  inviteSentValue = undefined;
  const inviteUnknown = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001' },
    context: personalCtx,
    contract: syntheticContracts.invitePagePersonalAdmin
  });
  assert.equal(inviteUnknown.ok, false);
  assert.equal(inviteUnknown.code, 'RESULT_UNKNOWN');

  const cancelOk = await transport({
    operation: 'cancelPageAdminInvite',
    input: { profileId: '880001', inviteId: 'inv_1' },
    context: personalCtx,
    contract: syntheticContracts.cancelPageAdminInvite
  });
  assert.equal(cancelOk.ok, true);

  const selfRemove = await transport({
    operation: 'removePagePersonalAdmin',
    input: { profileId: '880001', adminUserId: '10001' },
    context: personalCtx,
    contract: syntheticContracts.removePagePersonalAdmin
  });
  assert.equal(selfRemove.ok, false);
  assert.equal(selfRemove.code, 'SELF_REMOVAL_BLOCKED');

  const removeOk = await transport({
    operation: 'removePagePersonalAdmin',
    input: { profileId: '880001', adminUserId: '50001' },
    context: personalCtx,
    contract: syntheticContracts.removePagePersonalAdmin
  });
  assert.equal(removeOk.ok, true);

  forceThrow = true;
  const crashRes = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001' },
    context: personalCtx,
    contract: syntheticContracts.invitePagePersonalAdmin
  });
  assert.equal(crashRes.ok, false);
  assert.equal(crashRes.code, 'RESULT_UNKNOWN');
  forceThrow = false;

  force2136001 = true;
  const secRes = await transport({
    operation: 'invitePagePersonalAdmin',
    input: { profileId: '880001', targetUserId: '50001' },
    context: personalCtx,
    contract: syntheticContracts.invitePagePersonalAdmin
  });
  assert.equal(secRes.ok, false);
  assert.equal(secRes.code, 'SECURITY_CHALLENGE');

  const diagText = JSON.stringify([getDiagnosticEvents(), buildSanitizedDiagnosticsSummary({ mode: 'live' })]);
  assert.equal(diagText.includes(passwordCanary), false);
  assert.equal(diagText.includes(syntheticEnvelope), false);
  assert.equal(diagText.includes('EAAI_TEST'), false);
});

test('environment.mjs 路由与 session.mjs PERSONAL 作用域独立暂停门禁、切号失效及 verify() 清理', async () => {
  let failPageWith401 = false;
  const { storageArea } = makeStorage();
  const env = await createEnvironment({
    readJSON,
    storageArea,
    cookiesApi: { get: async () => ({ value: '10001' }) },
    fetchImpl: async url => {
      const u = new URL(String(url));
      if (u.pathname.includes('bootloader-endpoint')) {
        return new Response('"access_token":"EAAI_TEST" ["DTSGInitialData",[],{"token":"DTSG_TEST"}] ["LSD",[],{"token":"LSD_TEST"}]');
      }
      if (u.pathname === '/v16.0/me') return Response.json({ id: '10001', name: 'Test' });
      if (u.pathname === '/v16.0/me/businesses') return Response.json({ data: [{ id: '20001', name: 'BM1' }] });
      if (u.pathname === '/v18.0/me/accounts') {
        if (failPageWith401) return new Response(null, { status: 401 });
        return Response.json({
          data: [{ id: '770001', additional_profile_id: '880001', name: 'Page1', access_token: 'SECRET_PAGE_TOK' }],
          paging: { cursors: {} }
        });
      }
      throw new Error('Unexpected fetch: ' + u.href);
    }
  });

  const localStorage = makeMemoryLocalStorage();
  const session = new WorkbenchSession(env.adapterFor, { storage: localStorage });
  assert.equal(session.contextForPersonal(), null);
  assert.equal(session.adapterForPersonal().availability('listPages').code, 'IDENTITY_UNVERIFIED');

  const auth = await session.verify({ mode: 'live', role: 'A', bmId: '20001' });
  assert.equal(auth.ok, true);

  const personalCtx = session.contextForPersonal();
  assert.equal(personalCtx.bmId, 'PERSONAL');
  assert.equal(personalCtx.accountId, '10001');
  assert.equal(derivePersonalContext(session.context).bmId, 'PERSONAL');

  const personalAdapter = session.adapterForPersonal();
  const bmAdapter = session.adapterForBm('20001');
  const accountAdapter = session.adapterForAccount();

  const pagesRes = await personalAdapter.execute('listPages', {}, personalCtx);
  assert.equal(pagesRes.ok, true);
  assert.equal(pagesRes.data.items.length, 1);
  assert.equal(Object.hasOwn(pagesRes.data.items[0], 'access_token'), false);

  // Scope mismatch rejected
  assert.equal((await personalAdapter.execute('listPages', {}, session.contextForAccount())).code, 'IDENTITY_UNVERIFIED');

  // AUTH_EXPIRED in PERSONAL scope triggers account-level linkage pause across BM and ACCOUNT scopes, cleared after verify()
  failPageWith401 = true;
  const expiredRes = await personalAdapter.execute('listPages', {}, personalCtx);
  assert.equal(expiredRes.code, 'AUTH_EXPIRED');
  assert.equal(personalAdapter.platformStops.current().code, 'AUTH_EXPIRED');
  assert.equal(bmAdapter.platformStops.current().code, 'AUTH_EXPIRED');
  assert.equal(accountAdapter.platformStops.current().code, 'AUTH_EXPIRED');

  // Re-verifying clears account-level and PERSONAL .verification stops
  failPageWith401 = false;
  assert.equal((await session.verify({ mode: 'live', role: 'A', bmId: '20001' })).ok, true);
  assert.equal(session.adapterForPersonal().platformStops.current(), null);
  assert.equal(session.adapterForBm('20001').platformStops.current(), null);
  assert.equal(session.adapterForAccount().platformStops.current(), null);
  assert.equal((await session.adapterForPersonal().execute('listPages', {}, session.contextForPersonal())).ok, true);

  // invalidate() invalidates PERSONAL adapter
  session.invalidate();
  assert.equal(session.contextForPersonal(), null);
  assert.equal(session.adapterForPersonal().availability('listPages').code, 'IDENTITY_UNVERIFIED');
});
