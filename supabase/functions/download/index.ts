import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
/**
 * supabase/functions/download/index.ts
 *
 * Authenticated, Entitlement-Verified Download Gateway for Production.
 * Replaces local-only /api/download and /downloads/* paths on GitHub Pages.
 *
 * Accepts:
 *   GET  /functions/v1/download?type=zxp|zip|sfx-library&token=sfx_token_...
 *   POST /functions/v1/download  { type, token? | license_key? | email & payment_id? }
 *
 * Security:
 *   - Verifies HMAC-signed session token OR active license_key OR email+payment_id
 *   - Re-checks payment_orders in Supabase so refunded/revoked users are blocked immediately
 *   - Generates short-lived (60s) signed URLs from private Storage for plugin binaries
 *   - Never exposes private download URLs to unauthenticated or unpaid callers
 */

import { corsHeaders, handleCors } from '../_shared/cors.ts';
import { sha256, verifySignedDownloadToken } from '../_shared/crypto.ts';
import { resolveLatestRelease } from '../_shared/release-resolver.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const ALLOWED_TYPES = new Set(['zxp', 'zip', 'sfx-library']);

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' }
  });
}

Deno.serve(async (req: Request) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'GET' && req.method !== 'POST') {
    return json({ ok: false, message: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  if (!supabaseUrl || !serviceKey) {
    return json({ ok: false, message: 'Server configuration missing' }, 500);
  }

  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false }
  });

  const url = new URL(req.url);
  let body: Record<string, string> = {};
  if (req.method === 'POST') {
    try {
      body = await req.json();
    } catch {
      body = {};
    }
  }

  const downloadType = (url.searchParams.get('type') || body.type || 'zxp').trim().toLowerCase();
  if (!ALLOWED_TYPES.has(downloadType)) {
    return json({ ok: false, code: 'INVALID_TYPE', message: 'Invalid download type requested.' }, 400);
  }

  const authHeader = req.headers.get('Authorization') || '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.substring(7).trim() : '';
  const token = (url.searchParams.get('token') || body.token || bearerToken || '').trim();
  const licenseKey = (url.searchParams.get('license_key') || body.license_key || '').trim();
  const bodyEmail = (body.email || '').trim().toLowerCase();
  const bodyPaymentRef = (body.payment_id || body.order_id || '').trim();

  let verifiedEmail = '';
  let verifiedPaymentRef = '';
  let authorizedByLicense = false;

  // 1. Authenticate caller via signed sfx_token_...
  if (token && token.startsWith('sfx_token_')) {
    const payload = await verifySignedDownloadToken(token);
    if (!payload || typeof payload.email !== 'string') {
      return json({ ok: false, code: 'UNAUTHORIZED', message: 'Invalid or expired download token.' }, 401);
    }
    verifiedEmail = payload.email.trim().toLowerCase();
    verifiedPaymentRef = typeof payload.payment_id === 'string' ? payload.payment_id.trim() : '';
  } else if (licenseKey) {
    // 2. Or authenticate via active license key
    const cleanKey = licenseKey.toUpperCase();
    if (!/^SFX-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(cleanKey)) {
      return json({ ok: false, code: 'INVALID_LICENSE', message: 'Invalid license key format.' }, 403);
    }
    const keyHash = await sha256(cleanKey);
    const { data: licRow } = await supabase
      .from('licenses')
      .select('id, status, license_type, expires_at, customers!inner(email)')
      .eq('license_key_hash', keyHash)
      .maybeSingle();

    if (!licRow || licRow.status !== 'active') {
      return json({ ok: false, code: 'FORBIDDEN', message: 'License is invalid, revoked, or inactive.' }, 403);
    }
    if (licRow.expires_at && new Date(licRow.expires_at).getTime() < Date.now()) {
      return json({ ok: false, code: 'EXPIRED', message: 'License has expired.' }, 403);
    }
    // Strictly separate Trial vs Paid entitlements & protect Supabase Free-Tier Storage egress:
    // Trial licenses get the GitHub Release ZXP installer ONLY — never Master SFX Library or private Storage ZIPs.
    if (licRow.license_type === 'trial') {
      if (downloadType === 'sfx-library') {
        return json({
          ok: false,
          code: 'TRIAL_NO_LIBRARY_ACCESS',
          message: 'Free trial licenses include 72-hour plugin access only. Master SFX Library downloads require a full paid license.'
        }, 403);
      }
      if (downloadType !== 'zxp') {
        return json({
          ok: false,
          code: 'TRIAL_ZXP_ONLY',
          message: 'Free trial downloads are limited to the SFX Composer .zxp plugin installer.'
        }, 403);
      }
      return Response.redirect(
        'https://raw.githubusercontent.com/visualsadusk-source/Sfx-composer-updt/main/releases/SFX.Composer.v2.2.4.zxp',
        302
      );
    }
    verifiedEmail = ((licRow.customers as { email?: string })?.email || '').trim().toLowerCase();
    authorizedByLicense = true;
  } else if (bodyEmail && bodyPaymentRef && /^[A-Za-z0-9_-]{4,80}$/.test(bodyPaymentRef)) {
    // 3. Or authenticate via email + Razorpay payment/order ID
    verifiedEmail = bodyEmail;
    verifiedPaymentRef = bodyPaymentRef;
  } else {
    return json({ ok: false, code: 'UNAUTHORIZED', message: 'Authentication required to download.' }, 401);
  }

  // 4. Verify active, unrefunded purchase entitlement in payment_orders
  if (!authorizedByLicense) {
    if (!verifiedEmail) {
      return json({ ok: false, code: 'FORBIDDEN', message: 'Purchase verification failed.' }, 403);
    }
    let query = supabase
      .from('payment_orders')
      .select('id, payment_status, provider_payment_id, provider_order_id')
      .eq('customer_email', verifiedEmail);

    if (verifiedPaymentRef && /^[A-Za-z0-9_-]{4,80}$/.test(verifiedPaymentRef)) {
      query = query.or(`provider_payment_id.eq.${verifiedPaymentRef},provider_order_id.eq.${verifiedPaymentRef}`);
    }

    const { data: orderRows, error: ordErr } = await query.limit(10);
    if (ordErr) {
      console.error('Download entitlement DB error:', ordErr.message);
      return json({ ok: false, code: 'SERVER_ERROR', message: 'Failed to verify entitlement.' }, 500);
    }

    if (!orderRows || orderRows.length === 0) {
      return json({ ok: false, code: 'NOT_PAID', message: 'No verified purchase found.' }, 403);
    }

    const hasRefunded = orderRows.some((r: any) => r.payment_status === 'refunded' || r.payment_status === 'revoked');
    const hasCompleted = orderRows.some((r: any) => r.payment_status === 'completed' || r.payment_status === 'captured');

    if (hasRefunded && !hasCompleted) {
      return json({ ok: false, code: 'REFUNDED', message: 'This purchase has been refunded or revoked.' }, 403);
    }
    if (!hasCompleted) {
      return json({ ok: false, code: 'NOT_PAID', message: 'Payment is not completed.' }, 403);
    }
  }

  // 5. Deliver authorized asset
  if (downloadType === 'sfx-library') {
    const rawDriveIdOrUrl = (Deno.env.get('SFX_LIBRARY_DRIVE_FILE_ID') || Deno.env.get('SFX_LIBRARY_DRIVE_URL') || '').trim();
    const extractId = (val: string): string => {
      if (!val) return '';
      if (/^[A-Za-z0-9_-]{15,80}$/.test(val)) return val;
      const d = val.match(/\/d\/([A-Za-z0-9_-]{15,80})/);
      if (d) return d[1];
      const q = val.match(/[?&]id=([A-Za-z0-9_-]{15,80})/);
      return q ? q[1] : '';
    };
    const fileId = extractId(rawDriveIdOrUrl);
    if (!fileId) {
      return json({
        ok: false,
        code: 'LIBRARY_URL_NOT_CONFIGURED',
        message: 'SFX Library Google Drive file ID is not configured or invalid.'
      }, 503);
    }

    const directDriveUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
    try {
      const probe = await fetch(directDriveUrl, { method: 'HEAD', redirect: 'follow' });
      const ct = (probe.headers.get('content-type') || '').toLowerCase();
      if (probe.status === 404) {
        return json({ ok: false, code: 'DRIVE_FILE_NOT_FOUND', message: 'The 7GB Master SFX Library archive was not found on storage.' }, 404);
      }
      if (probe.status === 403 || probe.status === 401 || (probe.url && probe.url.includes('accounts.google.com'))) {
        return json({ ok: false, code: 'DRIVE_PERMISSION_DENIED', message: 'Storage permission denied for the library archive.' }, 403);
      }
      if (probe.status === 429 || ct.includes('text/html')) {
        return json({ ok: false, code: 'DRIVE_QUOTA_EXCEEDED', message: 'Google Drive download quota or confirmation wall encountered. Please try again shortly.' }, 503);
      }
    } catch (_probeErr) {
      return json({ ok: false, code: 'DRIVE_UNAVAILABLE', message: 'Could not reach storage provider to prepare download.' }, 502);
    }

    const accept = req.headers.get('Accept') || '';
    if (req.method === 'GET' && !accept.includes('application/json') && url.searchParams.get('format') !== 'json') {
      return Response.redirect(directDriveUrl, 302);
    }
    return json({ ok: true, type: 'sfx-library', download_ready: true, download_url: directDriveUrl });
  }

  // Plugin ZXP / ZIP resolved dynamically from Single Latest-Release Resolver
  const release = await resolveLatestRelease(supabase, { verifyStorageAsset: true });
  if (!release.ok || !release.available) {
    return json({
      ok: false,
      code: release.code || 'RELEASE_UNAVAILABLE',
      message: release.message || 'Latest approved release is currently unavailable.'
    }, 503);
  }

  const bucket = (Deno.env.get('SFX_DOWNLOAD_BUCKET') || 'private-downloads').trim();
  const objectPath = release.asset_name;
  const downloadName = downloadType === 'zip'
    ? objectPath.replace(/\.zxp$/i, '.zip')
    : objectPath;

  // Verify SHA-256 checksum if specified in manifest/release record
  if (release.sha256) {
    const { data: blobData, error: dlErr } = await supabase.storage.from(bucket).download(objectPath);
    if (dlErr || !blobData) {
      return json({ ok: false, code: 'ASSET_MISSING', message: 'Release package could not be verified.' }, 503);
    }
    const buf = new Uint8Array(await blobData.arrayBuffer());
    const digest = await crypto.subtle.digest('SHA-256', buf);
    const actualSha = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('').toLowerCase();
    if (actualSha !== release.sha256.toLowerCase()) {
      console.error(`Checksum mismatch for ${objectPath}: expected ${release.sha256}, got ${actualSha}`);
      return json({
        ok: false,
        code: 'CHECKSUM_MISMATCH',
        message: 'Release integrity check failed. Download blocked for your safety.'
      }, 503);
    }
  }

  const { data: signedData, error: signErr } = await supabase.storage
    .from(bucket)
    .createSignedUrl(objectPath, 60, { download: downloadName });

  if (signErr || !signedData?.signedUrl) {
    console.error('Signed URL generation error:', signErr?.message || 'missing asset');
    return json({
      ok: false,
      code: 'ASSET_UNAVAILABLE',
      message: 'Plugin installer package is not yet uploaded to private storage.'
    }, 503);
  }

  console.log(`[DOWNLOAD] granted type=${downloadType} version=${release.latest_version} asset=${objectPath}`);

  if (req.method === 'GET') {
    return Response.redirect(signedData.signedUrl, 302);
  }
  return json({
    ok: true,
    type: downloadType,
    version: release.latest_version,
    sha256: release.sha256,
    download_url: signedData.signedUrl
  });
});
