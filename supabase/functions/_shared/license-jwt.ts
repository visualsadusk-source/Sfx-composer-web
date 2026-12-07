/**
 * Server-side ES256 (ECDSA P-256 + SHA-256) Entitlement JWT Signer.
 * Signs short-lived license & offline-grace tokens using LICENSE_SIGNING_PRIVATE_KEY (PKCS#8).
 * Client ships ONLY the corresponding SPKI public key and cannot forge or extend offline_grace_until.
 */

export interface EntitlementTokenClaims {
  email: string;
  licenseType: 'paid' | 'trial';
  deviceId: string;
  offlineGraceDays: number;
  trialExpiresAtIso?: string | null;
  entitlements: {
    plan: 'pro' | 'trial_72h';
    core_features: boolean;
    master_sfx_library: boolean;
    premium_sfx_download: boolean;
  };
}

let cachedPrivateKey: CryptoKey | null = null;

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64
    .replace(/-----BEGIN [^-]+-----/g, '')
    .replace(/-----END [^-]+-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function getSigningPrivateKey(): Promise<CryptoKey | null> {
  if (cachedPrivateKey) return cachedPrivateKey;
  const raw = (Deno.env.get('LICENSE_SIGNING_PRIVATE_KEY') || '').trim();
  if (!raw) return null;
  const pkcs8 = base64ToBytes(raw);
  cachedPrivateKey = await crypto.subtle.importKey(
    'pkcs8',
    pkcs8,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  return cachedPrivateKey;
}

export async function signEntitlementJwt(claims: EntitlementTokenClaims): Promise<string | null> {
  const key = await getSigningPrivateKey();
  if (!key) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  const isTrial = claims.licenseType === 'trial';
  let trialExpSec: number | null = null;
  if (isTrial && claims.trialExpiresAtIso) {
    const ms = new Date(claims.trialExpiresAtIso).getTime();
    if (Number.isFinite(ms) && ms > 0) {
      trialExpSec = Math.floor(ms / 1000);
    }
  }

  // Offline grace timestamp is baked into the signed JWT so localStorage edits cannot extend it
  const offlineGraceUntilSec = isTrial
    ? (trialExpSec || (nowSec + 72 * 3600))
    : (nowSec + Math.max(1, claims.offlineGraceDays || 7) * 86400);

  const header = { alg: 'ES256', typ: 'JWT', kid: 'sfx-lic-2026-v1' };
  const payload = {
    iss: 'sfxcomposer-license-v1',
    sub: String(claims.email || '').trim().toLowerCase(),
    typ: claims.licenseType,
    dev: String(claims.deviceId || '').trim(),
    iat: nowSec,
    exp: offlineGraceUntilSec,
    offline_grace_until: offlineGraceUntilSec,
    trial_expires_at: trialExpSec,
    ent: claims.entitlements
  };

  const enc = new TextEncoder();
  const hB64 = base64UrlEncode(enc.encode(JSON.stringify(header)));
  const pB64 = base64UrlEncode(enc.encode(JSON.stringify(payload)));
  const signingInput = `${hB64}.${pB64}`;

  // Web Crypto ECDSA returns 64-byte IEEE P1363 (r || s) — standard RFC 7515 ES256 format
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    enc.encode(signingInput)
  );
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `${signingInput}.${sigB64}`;
}
