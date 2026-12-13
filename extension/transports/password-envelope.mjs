import { failure } from '../contract-adapter.mjs';
import { isNumericId } from './session-base.mjs';

export const META_LOGIN_PUBKEY_URL = 'https://www.facebook.com/login/';
export const REMEMBERED_PASSWORD_KEY_PREFIX = 'page.auth.remembered-password.v1.';

const CURVE25519_P = (1n << 255n) - 19n;
const CURVE25519_A24 = 121665n;
const MASK_64 = 0xffffffffffffffffn;
const POLY1305_P = (1n << 130n) - 5n;
const NACL_SIGMA = new Uint8Array([
  101, 120, 112, 97, 110, 100, 32, 51, 50, 45, 98, 121, 116, 101, 32, 107
]);

const BLAKE2B_IV = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n
];

const BLAKE2B_SIGMA = [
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

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function isValidHexPublicKey(value) {
  return typeof value === 'string' && /^[0-9a-fA-F]{64}$/.test(value.trim());
}

function isValidKeyId(value) {
  return Number.isInteger(value) && value >= 0 && value <= 255;
}

function hexToBytes(hex) {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function loadLe32(bytes, offset) {
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>> 0
  );
}

function storeLe32(out, offset, value) {
  out[offset] = value & 0xff;
  out[offset + 1] = (value >>> 8) & 0xff;
  out[offset + 2] = (value >>> 16) & 0xff;
  out[offset + 3] = (value >>> 24) & 0xff;
}

function rotl32(value, shift) {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function rotr64(value, shift) {
  return ((value >> BigInt(shift)) | (value << BigInt(64 - shift))) & MASK_64;
}

function bytesToLeBigInt(bytes) {
  let result = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

function leBigIntToBytes(value, length) {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = 0; i < length; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function x25519(scalarBytes, uCoordBytes) {
  const k = new Uint8Array(scalarBytes);
  k[0] &= 248;
  k[31] &= 127;
  k[31] |= 64;

  const u = new Uint8Array(uCoordBytes);
  u[31] &= 127;

  const kBig = bytesToLeBigInt(k);
  const x1 = bytesToLeBigInt(u) % CURVE25519_P;

  let x2 = 1n;
  let z2 = 0n;
  let x3 = x1;
  let z3 = 1n;
  let swap = 0n;

  for (let t = 254; t >= 0; t--) {
    const kt = (kBig >> BigInt(t)) & 1n;
    swap ^= kt;
    if (swap === 1n) {
      [x2, x3] = [x3, x2];
      [z2, z3] = [z3, z2];
    }
    swap = kt;

    const a = (x2 + z2) % CURVE25519_P;
    const aa = (a * a) % CURVE25519_P;
    const b = (x2 - z2 + CURVE25519_P) % CURVE25519_P;
    const bb = (b * b) % CURVE25519_P;
    const e = (aa - bb + CURVE25519_P) % CURVE25519_P;
    const c = (x3 + z3) % CURVE25519_P;
    const d = (x3 - z3 + CURVE25519_P) % CURVE25519_P;
    const da = (d * a) % CURVE25519_P;
    const cb = (c * b) % CURVE25519_P;
    const sum = (da + cb) % CURVE25519_P;
    const diff = (da - cb + CURVE25519_P) % CURVE25519_P;

    x3 = (sum * sum) % CURVE25519_P;
    z3 = (x1 * ((diff * diff) % CURVE25519_P)) % CURVE25519_P;
    x2 = (aa * bb) % CURVE25519_P;
    z2 = (e * ((aa + CURVE25519_A24 * e) % CURVE25519_P)) % CURVE25519_P;
  }

  if (swap === 1n) {
    [x2, x3] = [x3, x2];
    [z2, z3] = [z3, z2];
  }

  const res = (x2 * modPow(z2, CURVE25519_P - 2n, CURVE25519_P)) % CURVE25519_P;
  k.fill(0);
  u.fill(0);
  return leBigIntToBytes(res, 32);
}

function blake2b192(input) {
  const outLen = 24;
  const h = [...BLAKE2B_IV];
  h[0] ^= 0x01010000n ^ BigInt(outLen);

  const blockCount = Math.max(1, Math.ceil(input.length / 128));
  for (let b = 0; b < blockCount; b++) {
    const start = b * 128;
    const end = Math.min(input.length, start + 128);
    const block = new Uint8Array(128);
    block.set(input.subarray(start, end));

    const m = new Array(16);
    for (let i = 0; i < 16; i++) {
      m[i] = bytesToLeBigInt(block.subarray(i * 8, i * 8 + 8));
    }

    const v = new Array(16);
    for (let i = 0; i < 8; i++) {
      v[i] = h[i];
      v[i + 8] = BLAKE2B_IV[i];
    }
    const t = BigInt(end);
    v[12] ^= t & MASK_64;
    v[13] ^= (t >> 64n) & MASK_64;
    if (b === blockCount - 1) v[14] ^= MASK_64;

    const g = (a, bIdx, c, d, x, y) => {
      v[a] = (v[a] + v[bIdx] + x) & MASK_64;
      v[d] = rotr64(v[d] ^ v[a], 32);
      v[c] = (v[c] + v[d]) & MASK_64;
      v[bIdx] = rotr64(v[bIdx] ^ v[c], 24);
      v[a] = (v[a] + v[bIdx] + y) & MASK_64;
      v[d] = rotr64(v[d] ^ v[a], 16);
      v[c] = (v[c] + v[d]) & MASK_64;
      v[bIdx] = rotr64(v[bIdx] ^ v[c], 63);
    };

    for (let r = 0; r < 12; r++) {
      const s = BLAKE2B_SIGMA[r];
      g(0, 4, 8, 12, m[s[0]], m[s[1]]);
      g(1, 5, 9, 13, m[s[2]], m[s[3]]);
      g(2, 6, 10, 14, m[s[4]], m[s[5]]);
      g(3, 7, 11, 15, m[s[6]], m[s[7]]);
      g(0, 5, 10, 15, m[s[8]], m[s[9]]);
      g(1, 6, 11, 12, m[s[10]], m[s[11]]);
      g(2, 7, 8, 13, m[s[12]], m[s[13]]);
      g(3, 4, 9, 14, m[s[14]], m[s[15]]);
    }

    for (let i = 0; i < 8; i++) {
      h[i] ^= v[i] ^ v[i + 8];
    }
    block.fill(0);
  }

  const out = new Uint8Array(outLen);
  for (let i = 0; i < 3; i++) {
    out.set(leBigIntToBytes(h[i], 8), i * 8);
  }
  return out;
}

function salsaCore(state, isHsalsa) {
  const x = new Uint32Array(state);
  for (let i = 0; i < 10; i++) {
    x[4] ^= rotl32((x[0] + x[12]) >>> 0, 7);
    x[8] ^= rotl32((x[4] + x[0]) >>> 0, 9);
    x[12] ^= rotl32((x[8] + x[4]) >>> 0, 13);
    x[0] ^= rotl32((x[12] + x[8]) >>> 0, 18);

    x[9] ^= rotl32((x[5] + x[1]) >>> 0, 7);
    x[13] ^= rotl32((x[9] + x[5]) >>> 0, 9);
    x[1] ^= rotl32((x[13] + x[9]) >>> 0, 13);
    x[5] ^= rotl32((x[1] + x[13]) >>> 0, 18);

    x[14] ^= rotl32((x[10] + x[6]) >>> 0, 7);
    x[2] ^= rotl32((x[14] + x[10]) >>> 0, 9);
    x[6] ^= rotl32((x[2] + x[14]) >>> 0, 13);
    x[10] ^= rotl32((x[6] + x[2]) >>> 0, 18);

    x[3] ^= rotl32((x[15] + x[11]) >>> 0, 7);
    x[7] ^= rotl32((x[3] + x[15]) >>> 0, 9);
    x[11] ^= rotl32((x[7] + x[3]) >>> 0, 13);
    x[15] ^= rotl32((x[11] + x[7]) >>> 0, 18);

    x[1] ^= rotl32((x[0] + x[3]) >>> 0, 7);
    x[2] ^= rotl32((x[1] + x[0]) >>> 0, 9);
    x[3] ^= rotl32((x[2] + x[1]) >>> 0, 13);
    x[0] ^= rotl32((x[3] + x[2]) >>> 0, 18);

    x[6] ^= rotl32((x[5] + x[4]) >>> 0, 7);
    x[7] ^= rotl32((x[6] + x[5]) >>> 0, 9);
    x[4] ^= rotl32((x[7] + x[6]) >>> 0, 13);
    x[5] ^= rotl32((x[4] + x[7]) >>> 0, 18);

    x[11] ^= rotl32((x[10] + x[9]) >>> 0, 7);
    x[8] ^= rotl32((x[11] + x[10]) >>> 0, 9);
    x[9] ^= rotl32((x[8] + x[11]) >>> 0, 13);
    x[10] ^= rotl32((x[9] + x[8]) >>> 0, 18);

    x[12] ^= rotl32((x[15] + x[14]) >>> 0, 7);
    x[13] ^= rotl32((x[12] + x[15]) >>> 0, 9);
    x[14] ^= rotl32((x[13] + x[12]) >>> 0, 13);
    x[15] ^= rotl32((x[14] + x[13]) >>> 0, 18);
  }

  const out = new Uint8Array(isHsalsa ? 32 : 64);
  if (isHsalsa) {
    const indices = [0, 5, 10, 15, 6, 7, 8, 9];
    for (let i = 0; i < indices.length; i++) {
      storeLe32(out, i * 4, x[indices[i]]);
    }
  } else {
    for (let i = 0; i < 16; i++) {
      storeLe32(out, i * 4, (x[i] + state[i]) >>> 0);
    }
  }
  x.fill(0);
  return out;
}

function hsalsa20(key32, nonce16) {
  const state = new Uint32Array(16);
  state[0] = loadLe32(NACL_SIGMA, 0);
  state[5] = loadLe32(NACL_SIGMA, 4);
  state[10] = loadLe32(NACL_SIGMA, 8);
  state[15] = loadLe32(NACL_SIGMA, 12);
  for (let i = 0; i < 4; i++) state[1 + i] = loadLe32(key32, i * 4);
  for (let i = 0; i < 4; i++) state[11 + i] = loadLe32(key32, 16 + i * 4);
  for (let i = 0; i < 4; i++) state[6 + i] = loadLe32(nonce16, i * 4);
  const out = salsaCore(state, true);
  state.fill(0);
  return out;
}

function salsa20Block(key32, nonce8, counter = 0) {
  const state = new Uint32Array(16);
  state[0] = loadLe32(NACL_SIGMA, 0);
  state[5] = loadLe32(NACL_SIGMA, 4);
  state[10] = loadLe32(NACL_SIGMA, 8);
  state[15] = loadLe32(NACL_SIGMA, 12);
  for (let i = 0; i < 4; i++) state[1 + i] = loadLe32(key32, i * 4);
  for (let i = 0; i < 4; i++) state[11 + i] = loadLe32(key32, 16 + i * 4);
  state[6] = loadLe32(nonce8, 0);
  state[7] = loadLe32(nonce8, 4);
  state[8] = counter >>> 0;
  state[9] = 0;
  const out = salsaCore(state, false);
  state.fill(0);
  return out;
}

export function poly1305Tag(key32, message) {
  const rBytes = new Uint8Array(key32.subarray(0, 16));
  rBytes[3] &= 15;
  rBytes[7] &= 15;
  rBytes[11] &= 15;
  rBytes[15] &= 15;
  rBytes[4] &= 252;
  rBytes[8] &= 252;
  rBytes[12] &= 252;

  const r = bytesToLeBigInt(rBytes);
  const s = bytesToLeBigInt(key32.subarray(16, 32));
  let acc = 0n;

  for (let offset = 0; offset < message.length; offset += 16) {
    const chunk = message.subarray(offset, Math.min(message.length, offset + 16));
    const n = bytesToLeBigInt(chunk) + (1n << BigInt(chunk.length * 8));
    acc = ((acc + n) * r) % POLY1305_P;
  }

  const mac = (acc + s) & ((1n << 128n) - 1n);
  rBytes.fill(0);
  return leBigIntToBytes(mac, 16);
}

/**
 * Seal a 32-byte key using NaCl crypto_box_seal (X25519 + BLAKE2b-192 + XSalsa20-Poly1305).
 * Output layout: 32-byte ephemeral public key || 16-byte Poly1305 tag || 32-byte ciphertext.
 */
function sealBox(plaintextBytes, recipientPubKeyBytes, cryptoImpl) {
  if (plaintextBytes.length > 32) {
    throw new RangeError('sealBox payload exceeds 32 bytes');
  }
  const basePoint = new Uint8Array(32);
  basePoint[0] = 9;
  const ephemeralSecret = new Uint8Array(32);
  let ephemeralPublic = null;
  let sharedSecret = null;
  let beforeNmKey = null;
  let subKey = null;
  let keystream = null;
  let nonce = null;

  try {
    cryptoImpl.getRandomValues(ephemeralSecret);
    ephemeralPublic = x25519(ephemeralSecret, basePoint);
    sharedSecret = x25519(ephemeralSecret, recipientPubKeyBytes);

    const zero16 = new Uint8Array(16);
    beforeNmKey = hsalsa20(sharedSecret, zero16);

    const epkAndRpk = new Uint8Array(64);
    epkAndRpk.set(ephemeralPublic, 0);
    epkAndRpk.set(recipientPubKeyBytes, 32);
    nonce = blake2b192(epkAndRpk);

    subKey = hsalsa20(beforeNmKey, nonce.subarray(0, 16));
    keystream = salsa20Block(subKey, nonce.subarray(16, 24), 0);

    const ciphertext = new Uint8Array(plaintextBytes.length);
    for (let i = 0; i < plaintextBytes.length; i++) {
      ciphertext[i] = plaintextBytes[i] ^ keystream[32 + i];
    }
    const tag = poly1305Tag(keystream.subarray(0, 32), ciphertext);

    const sealed = new Uint8Array(32 + 16 + ciphertext.length);
    sealed.set(ephemeralPublic, 0);
    sealed.set(tag, 32);
    sealed.set(ciphertext, 48);
    return sealed;
  } finally {
    ephemeralSecret.fill(0);
    sharedSecret?.fill(0);
    beforeNmKey?.fill(0);
    subKey?.fill(0);
    keystream?.fill(0);
    nonce?.fill(0);
  }
}

function extractKeyPairFromObject(candidate) {
  if (!isPlainObject(candidate)) return null;
  if (isValidHexPublicKey(candidate.public_key) && isValidKeyId(candidate.key_id)) {
    return { publicKey: candidate.public_key.trim(), keyId: candidate.key_id };
  }
  if (isValidHexPublicKey(candidate.publicKey) && isValidKeyId(candidate.keyId)) {
    return { publicKey: candidate.publicKey.trim(), keyId: candidate.keyId };
  }
  return null;
}

function buildEncryptionDataMatchers(outerKey, innerKey) {
  const outerPrefix = innerKey
    ? `"${outerKey}"\\s*:\\s*\\{[^{}]{0,120}"${innerKey}"\\s*:\\s*\\{`
    : `"${outerKey}"\\s*:\\s*\\{`;
  const outerPrefixEscaped = innerKey
    ? `\\\\"${outerKey}\\\\"\\s*:\\s*\\{[^{}]{0,120}\\\\"${innerKey}\\\\"\\s*:\\s*\\{`
    : `\\\\"${outerKey}\\\\"\\s*:\\s*\\{`;
  const keyIdField = outerKey === 'pubKey' ? 'keyId' : 'key_id';
  const pubKeyField = outerKey === 'pubKey' ? 'publicKey' : 'public_key';
  return [
    {
      regex: new RegExp(`${outerPrefix}[^{}]{0,400}"${keyIdField}"\\s*:\\s*(\\d{1,3})(?=\\s*[,}])[^{}]{0,400}"${pubKeyField}"\\s*:\\s*"([0-9a-fA-F]{64})"`, 'g'),
      keyIdFirst: true
    },
    {
      regex: new RegExp(`${outerPrefix}[^{}]{0,400}"${pubKeyField}"\\s*:\\s*"([0-9a-fA-F]{64})"[^{}]{0,400}"${keyIdField}"\\s*:\\s*(\\d{1,3})(?=\\s*[,}])`, 'g'),
      keyIdFirst: false
    },
    {
      regex: new RegExp(`${outerPrefixEscaped}[^{}]{0,400}\\\\"${keyIdField}\\\\"\\s*:\\s*(\\d{1,3})(?=\\s*[,}])[^{}]{0,400}\\\\"${pubKeyField}\\\\"\\s*:\\s*\\\\"([0-9a-fA-F]{64})\\\\"`, 'g'),
      keyIdFirst: true
    },
    {
      regex: new RegExp(`${outerPrefixEscaped}[^{}]{0,400}\\\\"${pubKeyField}\\\\"\\s*:\\s*\\\\"([0-9a-fA-F]{64})\\\\"[^{}]{0,400}\\\\"${keyIdField}\\\\"\\s*:\\s*(\\d{1,3})(?=\\s*[,}])`, 'g'),
      keyIdFirst: false
    }
  ];
}

const PASSWORD_PUBLIC_KEY_MATCHERS = [
  ...buildEncryptionDataMatchers('caa_password_encryption_data', 'encryption_data'),
  ...buildEncryptionDataMatchers('password_encryption', 'encryption_data'),
  ...buildEncryptionDataMatchers('pubKey', null)
];

/**
 * Extract Meta login password public key (`publicKey` 64-hex + integer `keyId`) from JSON or HTML.
 * Prioritizes `caa_password_encryption_data.encryption_data` and `password_encryption.encryption_data`,
 * requires bare integer `key_id` in `0..255` (excluding InstagramPasswordEncryption string `key_id`),
 * and preserves legacy `pubKey` compatibility.
 */
export function extractPasswordPublicKey(source) {
  if (isPlainObject(source)) {
    const candidates = [
      source.caa_password_encryption_data?.encryption_data,
      source.password_encryption?.encryption_data,
      source.encryption_data,
      source.pubKey,
      source
    ];
    for (const candidate of candidates) {
      const pair = extractKeyPairFromObject(candidate);
      if (pair) return pair;
    }
    return null;
  }

  if (typeof source !== 'string' || !source) return null;

  const trimmed = source.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const fromObj = extractPasswordPublicKey(parsed);
      if (fromObj) return fromObj;
    } catch {
      // Fall through to regex extraction on HTML/JS payloads.
    }
  }

  for (const { regex, keyIdFirst } of PASSWORD_PUBLIC_KEY_MATCHERS) {
    regex.lastIndex = 0;
    for (const match of source.matchAll(regex)) {
      const publicKey = keyIdFirst ? match[2] : match[1];
      const keyId = Number(keyIdFirst ? match[1] : match[2]);
      if (isValidHexPublicKey(publicKey) && isValidKeyId(keyId)) {
        return { publicKey: publicKey.trim(), keyId };
      }
    }
  }
  return null;
}

/**
 * Fetch Meta's latest login password encryption public key without cookies (`credentials: 'omit'`).
 * Never throws; returns standard Result / Failure.
 */
export async function fetchMetaPasswordPublicKey({
  fetchImpl = globalThis.fetch,
  url = META_LOGIN_PUBKEY_URL,
  signal
} = {}) {
  if (signal?.aborted) {
    return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
  }
  if (typeof fetchImpl !== 'function') {
    return failure('CRYPTO_FAILED', '缺少可用的网络请求实现，无法获取密码公钥');
  }

  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'follow',
      signal
    });
  } catch {
    if (signal?.aborted) return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
    return failure('READ_FAILED', '获取平台密码加密公钥失败');
  }

  if (signal?.aborted) {
    return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
  }
  if (!response?.ok) {
    return failure('READ_FAILED', `获取平台密码加密公钥失败（HTTP ${response?.status ?? 0}）`);
  }

  let text;
  try {
    text = await response.text();
  } catch {
    return failure('READ_FAILED', '读取平台密码加密公钥响应失败');
  }

  const extracted = extractPasswordPublicKey(text);
  if (!extracted) {
    return failure('READ_FAILED', '未能从平台页面解析有效的密码加密公钥');
  }
  return { ok: true, data: extracted };
}

/**
 * Encrypt a password locally into Meta `#PWD_BROWSER:5:<ts>:<base64>` envelope using WebCrypto AES-256-GCM
 * and NaCl sealed-box key wrapping. Clears plaintext and ephemeral AES key buffers immediately after sealing.
 */
export async function encryptPasswordEnvelope(passwordOrOptions, maybeOptions = {}) {
  const options = typeof passwordOrOptions === 'string'
    ? { ...maybeOptions, password: passwordOrOptions }
    : (isPlainObject(passwordOrOptions) ? passwordOrOptions : {});

  const {
    password,
    fetchImpl = globalThis.fetch,
    publicKey,
    keyId,
    url = META_LOGIN_PUBKEY_URL,
    timestamp,
    now = Date.now,
    signal,
    cryptoImpl = globalThis.crypto
  } = options;

  if (typeof password !== 'string' || password.length === 0) {
    return failure('INVALID_INPUT', '请输入有效的登录密码');
  }
  if (signal?.aborted) {
    return failure('IDENTITY_UNVERIFIED', '操作环境已切换');
  }
  if (!cryptoImpl?.subtle || typeof cryptoImpl.getRandomValues !== 'function') {
    return failure('CRYPTO_FAILED', '当前环境不支持 WebCrypto 本地加密');
  }

  let resolvedKey;
  if (publicKey !== undefined || keyId !== undefined) {
    if (!isValidHexPublicKey(publicKey) || !isValidKeyId(keyId)) {
      return failure('INVALID_INPUT', '密码加密公钥或密钥编号无效');
    }
    resolvedKey = { publicKey: publicKey.trim(), keyId };
  } else {
    const keyRes = await fetchMetaPasswordPublicKey({ fetchImpl, url, signal });
    if (!keyRes.ok) return keyRes;
    resolvedKey = keyRes.data;
  }

  const tsSeconds = timestamp !== undefined
    ? String(timestamp)
    : String(Math.floor(Number(now()) / 1000));
  if (!/^\d+$/.test(tsSeconds)) {
    return failure('INVALID_INPUT', '密码加密时间戳无效');
  }

  const encoder = new TextEncoder();
  const plaintextBytes = encoder.encode(password);
  const aesKeyBytes = new Uint8Array(32);
  const aadBytes = encoder.encode(tsSeconds);
  const zeroIv = new Uint8Array(12);
  const recipientPubKeyBytes = hexToBytes(resolvedKey.publicKey);

  try {
    cryptoImpl.getRandomValues(aesKeyBytes);

    const cryptoKey = await cryptoImpl.subtle.importKey(
      'raw',
      aesKeyBytes,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    );

    const encryptedBuffer = await cryptoImpl.subtle.encrypt(
      { name: 'AES-GCM', iv: zeroIv, additionalData: aadBytes, tagLength: 128 },
      cryptoKey,
      plaintextBytes
    );
    const encryptedBytes = new Uint8Array(encryptedBuffer);
    if (encryptedBytes.length < 16) {
      return failure('CRYPTO_FAILED', '本地密码加密输出长度异常');
    }

    const ciphertext = encryptedBytes.subarray(0, encryptedBytes.length - 16);
    const gcmTag = encryptedBytes.subarray(encryptedBytes.length - 16);
    const sealedKey = sealBox(aesKeyBytes, recipientPubKeyBytes, cryptoImpl);

    const envelopeBytes = new Uint8Array(4 + sealedKey.length + gcmTag.length + ciphertext.length);
    envelopeBytes[0] = 0x01;
    envelopeBytes[1] = resolvedKey.keyId & 0xff;
    envelopeBytes[2] = sealedKey.length & 0xff;
    envelopeBytes[3] = (sealedKey.length >> 8) & 0xff;
    envelopeBytes.set(sealedKey, 4);
    envelopeBytes.set(gcmTag, 4 + sealedKey.length);
    envelopeBytes.set(ciphertext, 4 + sealedKey.length + gcmTag.length);

    const encoded = bytesToBase64(envelopeBytes);
    const envelope = `#PWD_BROWSER:5:${tsSeconds}:${encoded}`;

    return {
      ok: true,
      data: {
        envelope,
        timestamp: tsSeconds,
        keyId: resolvedKey.keyId,
        version: 5
      }
    };
  } catch {
    return failure('CRYPTO_FAILED', '本地密码加密失败');
  } finally {
    plaintextBytes.fill(0);
    aesKeyBytes.fill(0);
    recipientPubKeyBytes.fill(0);
  }
}

export function rememberedPasswordKey(accountId) {
  if (!isNumericId(accountId)) return null;
  return `${REMEMBERED_PASSWORD_KEY_PREFIX}${accountId}`;
}

/**
 * Controlled local storage wrapper for optional remembered password in Page bulk auth.
 * Uses only private key `page.auth.remembered-password.v1.<accountId>`.
 */
export function createRememberedPasswordStore({
  storageArea = globalThis.chrome?.storage?.local,
  accountId
} = {}) {
  const key = rememberedPasswordKey(accountId);

  const unavailable = () => failure('CONFIG_UNAVAILABLE', '无法访问本地记住密码存储');

  return {
    key,
    async load() {
      if (!key) return failure('INVALID_INPUT', '账号编号无效，无法读取已记住密码');
      if (typeof storageArea?.get !== 'function') return unavailable();
      try {
        const stored = (await storageArea.get(key))?.[key];
        if (!stored || typeof stored.password !== 'string' || stored.password.length === 0) {
          return { ok: true, data: { hasPassword: false, password: null, updatedAt: null } };
        }
        return {
          ok: true,
          data: {
            hasPassword: true,
            password: stored.password,
            updatedAt: Number.isSafeInteger(stored.updatedAt) ? stored.updatedAt : null
          }
        };
      } catch {
        return unavailable();
      }
    },
    async save(password) {
      if (!key) return failure('INVALID_INPUT', '账号编号无效，无法保存已记住密码');
      if (typeof password !== 'string' || password.length === 0) {
        return failure('INVALID_INPUT', '请输入有效的登录密码');
      }
      if (typeof storageArea?.set !== 'function') return unavailable();
      try {
        if (typeof storageArea.setAccessLevel === 'function') {
          await storageArea.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
        }
        await storageArea.set({
          [key]: {
            version: 1,
            password,
            updatedAt: Date.now()
          }
        });
        return { ok: true, data: { saved: true } };
      } catch {
        return unavailable();
      }
    },
    async clear() {
      if (!key) return failure('INVALID_INPUT', '账号编号无效，无法清除已记住密码');
      if (typeof storageArea?.remove !== 'function') return unavailable();
      try {
        await storageArea.remove(key);
        return { ok: true, data: { cleared: true } };
      } catch {
        return unavailable();
      }
    }
  };
}
