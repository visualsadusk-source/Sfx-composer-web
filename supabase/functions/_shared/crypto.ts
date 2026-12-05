import { getSupabaseSecretKey } from './supabase-admin.ts';

/**
 * Cryptographic helpers for SFX Composer licensing backend.
 * Provides:
 *  - High-entropy license key generation (avoiding ambiguous glyphs 0, O, 1, I)
 *  - Cryptographic SHA-256 hashing for fast database lookup & verification
 *  - Authenticated AES-256-GCM server-side encryption/decryption for secure key recovery
 */

export function generateLicenseKey(): string {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const randomBytes = new Uint8Array(16);
  crypto.getRandomValues(randomBytes);

  const chunks: string[] = ['SFX'];
  for (let c = 0; c < 4; c++) {
    let chunk = '';
    for (let i = 0; i < 4; i++) {
      const idx = randomBytes[c * 4 + i] % chars.length;
      chunk += chars[idx];
    }
    chunks.push(chunk);
  }
  return chunks.join('-');
}

export async function sha256(text: string): Promise<string> {
  const buffer = new TextEncoder().encode(text.trim().toUpperCase());
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function getEncryptionCryptoKey(customSecret?: string): Promise<CryptoKey> {
  let secretHex = (customSecret || Deno.env.get('LICENSE_ENCRYPTION_KEY') || '').trim();
  if (!secretHex) {
    const sKey = (getSupabaseSecretKey() || '').trim();
    if (!sKey) {
      throw new Error('Fail-closed: LICENSE_ENCRYPTION_KEY or SUPABASE_SECRET_KEY must be configured');
    }
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(sKey));
    secretHex = bytesToHex(new Uint8Array(buf));
  }

  // Ensure key bytes is exactly 32 bytes (256-bit)
  let keyBytes: Uint8Array;
  if (/^[0-9a-fA-F]{64}$/.test(secretHex)) {
    keyBytes = hexToBytes(secretHex);
  } else {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secretHex));
    keyBytes = new Uint8Array(hash);
  }

  return await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts a plaintext license key using AES-256-GCM.
 * Output format: "ivHex:ciphertextAndTagHex"
 */
export async function encryptLicenseKey(plaintext: string, secret?: string): Promise<string> {
  try {
    const key = await getEncryptionCryptoKey(secret);
    const iv = new Uint8Array(12);
    crypto.getRandomValues(iv);

    const encoded = new TextEncoder().encode(plaintext.trim());
    const encryptedBuffer = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv },
      key,
      encoded
    );

    const ivHex = bytesToHex(iv);
    const cipherHex = bytesToHex(new Uint8Array(encryptedBuffer));
    return `${ivHex}:${cipherHex}`;
  } catch (err) {
    console.error('Failed to encrypt license key:', err);
    throw new Error('Encryption failed');
  }
}

/**
 * Decrypts an encrypted license key payload formatted as "ivHex:ciphertextAndTagHex".
 * Returns the original plaintext key or null if decryption fails.
 */
export async function decryptLicenseKey(payload: string, secret?: string): Promise<string | null> {
  if (!payload || !payload.includes(':')) {
    return null;
  }
  try {
    const [ivHex, cipherHex] = payload.split(':');
    if (!ivHex || !cipherHex) return null;

    const iv = hexToBytes(ivHex);
    const cipherBytes = hexToBytes(cipherHex);
    const key = await getEncryptionCryptoKey(secret);

    const decryptedBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv },
      key,
      cipherBytes
    );

    return new TextDecoder().decode(decryptedBuffer);
  } catch (err) {
    console.warn('Failed to decrypt license key:', err);
    return null;
  }
}

/**
 * Constant-time string comparison to prevent timing side-channel attacks on HMACs.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function getSigningSecret(): string {
  const secret = (
    Deno.env.get('LICENSE_ENCRYPTION_KEY') ||
    getSupabaseSecretKey() ||
    Deno.env.get('RAZORPAY_KEY_SECRET') ||
    ''
  ).trim();
  if (!secret) {
    throw new Error('No server signing secret configured');
  }
  return secret;
}

async function hmacSha256Hex(data: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBytes = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return bytesToHex(new Uint8Array(sigBytes));
}

/**
 * Generates an HMAC-SHA256 signed, expiring session/download token:
 *   sfx_token_<base64(json)>.<hmacHex>
 */
export async function createSignedDownloadToken(
  payload: Record<string, unknown>,
  expiresInMs = 24 * 60 * 60 * 1000
): Promise<string> {
  const secret = getSigningSecret();
  const tokenPayload = {
    ...payload,
    exp: Date.now() + expiresInMs
  };
  const data = btoa(JSON.stringify(tokenPayload));
  const sig = await hmacSha256Hex(data, secret);
  return `sfx_token_${data}.${sig}`;
}

/**
 * Verifies an HMAC-SHA256 signed sfx_token_... and checks expiration.
 */
export async function verifySignedDownloadToken(
  token: string
): Promise<Record<string, unknown> | null> {
  if (!token || typeof token !== 'string' || !token.startsWith('sfx_token_')) {
    return null;
  }
  const raw = token.substring('sfx_token_'.length);
  const parts = raw.split('.');
  if (parts.length !== 2) {
    return null;
  }
  const [data, sig] = parts;
  if (!data || !sig) return null;

  try {
    const primarySecret = getSigningSecret();
    const expectedSig = await hmacSha256Hex(data, primarySecret);
    let sigValid = constantTimeEqual(sig.toLowerCase(), expectedSig.toLowerCase());

    // Zero-downtime key rotation: accept tokens signed with SIGNING_SECRET_PREVIOUS if configured
    if (!sigValid) {
      const prevSecret = (Deno.env.get('SIGNING_SECRET_PREVIOUS') || '').trim();
      if (prevSecret) {
        const prevSig = await hmacSha256Hex(data, prevSecret);
        sigValid = constantTimeEqual(sig.toLowerCase(), prevSig.toLowerCase());
      }
    }

    if (!sigValid) {
      return null;
    }
    const parsed = JSON.parse(atob(data));
    if (!parsed || typeof parsed !== 'object' || !parsed.exp || Number(parsed.exp) <= Date.now()) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Verifies an ECDSA P-256 SHA-256 device proof signature over `message`.
 * Accepts either a JWK public key object ({ kty: 'EC', crv: 'P-256', x, y })
 * or a Base64-encoded SPKI DER public key string, plus a Base64 IEEE-P1363 signature.
 */
export async function verifyEcdsaDeviceProof(
  publicKeyInput: JsonWebKey | string,
  message: string,
  signatureBase64: string
): Promise<boolean> {
  try {
    if (!publicKeyInput || !signatureBase64) {
      return false;
    }
    let key: CryptoKey;
    if (typeof publicKeyInput === 'string') {
      const cleanSpki = publicKeyInput.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
      const spkiBin = atob(cleanSpki);
      const spkiBytes = new Uint8Array(spkiBin.length);
      for (let i = 0; i < spkiBin.length; i++) spkiBytes[i] = spkiBin.charCodeAt(i);
      key = await crypto.subtle.importKey(
        'spki',
        spkiBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
    } else {
      if (publicKeyInput.kty !== 'EC' || publicKeyInput.crv !== 'P-256' || !publicKeyInput.x || !publicKeyInput.y) {
        return false;
      }
      key = await crypto.subtle.importKey(
        'jwk',
        { kty: 'EC', crv: 'P-256', x: publicKeyInput.x, y: publicKeyInput.y },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
    }
    const sigBin = atob(signatureBase64);
    const sigBytes = new Uint8Array(sigBin.length);
    for (let i = 0; i < sigBin.length; i++) sigBytes[i] = sigBin.charCodeAt(i);
    const msgBytes = new TextEncoder().encode(message);
    return await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      sigBytes,
      msgBytes
    );
  } catch {
    return false;
  }
}
