import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { corsHeaders, handleCors } from '../_shared/cors.ts';
import {
  generateLicenseKey,
  sha256,
  encryptLicenseKey,
  constantTimeEqual,
  createSignedDownloadToken
} from '../_shared/crypto.ts';
import { resolveLatestRelease } from '../_shared/release-resolver.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

async function verifyHmacSha256(data: string, signature: string, secret: string): Promise<boolean> {
  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const signatureBytes = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
    const hexSignature = Array.from(new Uint8Array(signatureBytes))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('')
      .toLowerCase();
    return constantTimeEqual(hexSignature, signature.trim().toLowerCase());
  } catch (err) {
    console.error('HMAC verification error:', err);
    return false;
  }
}

Deno.serve(async (req: Request) => {
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, message: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  try {
    const body = await req.json().catch(() => ({}));
    const {
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      email,
      name
    } = body;

    if (!razorpay_order_id || !razorpay_payment_id || !email) {
      return new Response(JSON.stringify({
        ok: false,
        message: 'Missing required parameters (razorpay_order_id, razorpay_payment_id, email).'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const rzpSecret = (Deno.env.get('RAZORPAY_KEY_SECRET') || '').trim();

    if (!rzpSecret) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'MISSING_SECRET',
        message: 'RAZORPAY_KEY_SECRET is not configured in Supabase secrets.'
      }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 1. Cryptographic HMAC-SHA256 signature verification
    const payload = `${razorpay_order_id}|${razorpay_payment_id}`;
    const isValid = await verifyHmacSha256(payload, razorpay_signature || '', rzpSecret);
    if (!isValid) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INVALID_SIGNATURE',
        message: 'Razorpay payment signature verification failed. Untrusted payment.'
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
    const supabaseServiceKey = getSupabaseSecretKey();
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // 2. Authoritative Amount, Currency & Ownership Verification against server-created payment_orders
    const { data: existingOrder } = await supabase
      .from('payment_orders')
      .select('*')
      .eq('provider_order_id', razorpay_order_id)
      .maybeSingle();

    if (!existingOrder) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'ORDER_NOT_FOUND',
        message: 'Payment order not found on server.'
      }), {
        status: 404,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const orderEmail = String(existingOrder.customer_email || '').trim().toLowerCase();
    if (orderEmail && orderEmail !== cleanEmail) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'ORDER_OWNERSHIP_MISMATCH',
        message: 'Payment order does not belong to the provided email address.'
      }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const expectedAmountMinor = Math.round(Number(existingOrder.amount) * 100);
    const expectedCurrency = String(existingOrder.currency || 'INR').toUpperCase();

    if (expectedAmountMinor < 100 || (expectedCurrency !== 'INR' && expectedCurrency !== 'USD')) {
      return new Response(JSON.stringify({
        ok: false,
        code: 'INVALID_AMOUNT_OR_CURRENCY',
        message: `Order amount/currency invalid: ${expectedCurrency} ${expectedAmountMinor}`
      }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // 3. Authoritative Razorpay API payment capture check (fail closed on API failure)
    const rzpKeyId = (Deno.env.get('RAZORPAY_KEY_ID') || '').trim();
    const detectedEnv = rzpKeyId.startsWith('rzp_live_') ? 'LIVE' : (rzpKeyId.startsWith('rzp_test_') ? 'TEST' : 'UNKNOWN');
    let detectedMethod: string | null = null;

    if (rzpKeyId && rzpSecret) {
      try {
        const basicAuth = btoa(`${rzpKeyId}:${rzpSecret}`);
        const rzpPayRes = await fetch(`https://api.razorpay.com/v1/payments/${razorpay_payment_id}`, {
          headers: { 'Authorization': `Basic ${basicAuth}` }
        });
        if (!rzpPayRes.ok) {
          return new Response(JSON.stringify({
            ok: false,
            code: 'RAZORPAY_LOOKUP_FAILED',
            message: `Razorpay payment verification failed (HTTP ${rzpPayRes.status}).`
          }), {
            status: 502,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        const rzpPayData = await rzpPayRes.json();
        if (rzpPayData.method) detectedMethod = String(rzpPayData.method).toLowerCase();
        if (rzpPayData.order_id && rzpPayData.order_id !== razorpay_order_id) {
          return new Response(JSON.stringify({
            ok: false,
            code: 'ORDER_MISMATCH',
            message: 'Razorpay payment does not belong to the specified order.'
          }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        if (rzpPayData.status !== 'captured' && rzpPayData.status !== 'authorized') {
          return new Response(JSON.stringify({
            ok: false,
            code: 'PAYMENT_NOT_CAPTURED',
            message: `Payment status is '${rzpPayData.status}'. Only captured or authorized payments can be fulfilled.`
          }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
        if (Number(rzpPayData.amount) !== expectedAmountMinor || String(rzpPayData.currency || '').toUpperCase() !== expectedCurrency) {
          return new Response(JSON.stringify({
            ok: false,
            code: 'AMOUNT_MISMATCH',
            message: `Razorpay payment amount mismatch: expected ${expectedAmountMinor} ${expectedCurrency}, received ${rzpPayData.amount} ${rzpPayData.currency}`
          }), {
            status: 400,
            headers: { ...corsHeaders, 'Content-Type': 'application/json' }
          });
        }
      } catch (e) {
        console.error('Razorpay API verification network error:', e);
        return new Response(JSON.stringify({
          ok: false,
          code: 'RAZORPAY_LOOKUP_FAILED',
          message: 'Unable to verify payment status with Razorpay.'
        }), {
          status: 502,
          headers: { ...corsHeaders, 'Content-Type': 'application/json' }
        });
      }
    }

    // 4. Generate unique license key & cryptographic SHA-256 hash & AES-256-GCM ciphertext
    const rawLicenseKey = generateLicenseKey();
    const keyHash = await sha256(rawLicenseKey);
    const encryptedKey = await encryptLicenseKey(rawLicenseKey);

    // 5. Complete order idempotently in Supabase
    const { data: orderData, error: orderError } = await supabase.rpc('sfx_complete_payment_order', {
      p_provider_order_id: razorpay_order_id,
      p_provider_payment_id: razorpay_payment_id,
      p_signature: razorpay_signature,
      p_license_key_hash: keyHash,
      p_expires_at: null, // Lifetime license
      p_max_devices: 1,
      p_encrypted_license_key: encryptedKey
    });

    if (orderError) {
      console.error('Database completion error:', orderError);
      return new Response(JSON.stringify({ ok: false, message: orderError.message }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    // Store customer name, authoritative environment, and payment method on payment_orders
    const postVerifyUpdate: Record<string, unknown> = {
      environment: detectedEnv,
      updated_at: new Date().toISOString()
    };
    if (name) postVerifyUpdate.customer_name = name.trim();
    if (detectedMethod) postVerifyUpdate.payment_method = detectedMethod;
    await supabase
      .from('payment_orders')
      .update(postVerifyUpdate)
      .eq('provider_order_id', razorpay_order_id);

    // Log verified payment & license generation funnel events
    try {
      const attemptBase = {
        environment: detectedEnv,
        customer_email: cleanEmail,
        razorpay_order_id: razorpay_order_id,
        razorpay_payment_id: razorpay_payment_id,
        product_id: 'sfx_composer_bundle',
        coupon_code: existingOrder?.coupon_code || null,
        amount: Number(existingOrder?.amount || (expectedAmountMinor / 100)),
        currency: expectedCurrency,
        metadata: {
          customer_name: name ? name.trim() : null,
          payment_method: detectedMethod || 'razorpay'
        }
      };
      await supabase.from('payment_attempts').insert([
        { ...attemptBase, event_type: 'payment_verified' },
        { ...attemptBase, event_type: 'payment_succeeded' },
        { ...attemptBase, event_type: 'license_generated', metadata: { ...attemptBase.metadata, license_id: orderData?.license_id || null } }
      ]);
    } catch (_logErr) {
      // Non-blocking telemetry
    }

    // 6. Record coupon redemption atomically & idempotently ONLY after verified payment
    if (existingOrder?.coupon_id) {
      await supabase.rpc('sfx_record_coupon_redemption_v1', {
        p_coupon_id: existingOrder.coupon_id,
        p_coupon_code: existingOrder.coupon_code || '',
        p_customer_email: cleanEmail,
        p_razorpay_order_id: razorpay_order_id,
        p_razorpay_payment_id: razorpay_payment_id,
        p_currency: expectedCurrency,
        p_original_amount: Number(existingOrder.original_amount || existingOrder.amount),
        p_discount_amount: Number(existingOrder.discount_amount || 0),
        p_final_amount: Number(existingOrder.amount)
      });
    }

    const sessionToken = await createSignedDownloadToken({
      email: cleanEmail,
      payment_id: razorpay_payment_id
    }, 30 * 24 * 3600 * 1000);
    const functionsBase = `${supabaseUrl.replace(/\/$/, '')}/functions/v1`;
    const latestRelease = await resolveLatestRelease(supabase, { verifyStorageAsset: false });
    const resolvedVersion = latestRelease.ok ? latestRelease.latest_version : null;

    return new Response(JSON.stringify({
      ok: true,
      verified: true,
      license_key: rawLicenseKey,
      email: cleanEmail,
      order_id: razorpay_order_id,
      payment_id: razorpay_payment_id,
      token: sessionToken,
      license_id: orderData.license_id,
      coupon_code: existingOrder?.coupon_code || null,
      discount_amount: Number(existingOrder?.discount_amount || 0),
      final_amount: Number(existingOrder?.amount || (expectedAmountMinor / 100)),
      release: latestRelease.ok ? {
        version: latestRelease.latest_version,
        release_date: latestRelease.release_date,
        changelog: latestRelease.changelog,
        sha256: latestRelease.sha256
      } : null,
      delivery: {
        mode: 'web_dashboard',
        status: 'ready',
        info: 'License generated and ready for instant activation in My License & Downloads.'
      },
      downloads: {
        version: resolvedVersion ? `v${resolvedVersion}` : null,
        zxp_url: `${functionsBase}/download?type=zxp&token=${encodeURIComponent(sessionToken)}`,
        zip_url: `${functionsBase}/download?type=zip&token=${encodeURIComponent(sessionToken)}`,
        sfx_library_url: `${functionsBase}/download?type=sfx-library&token=${encodeURIComponent(sessionToken)}`
      }
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    console.error('Unhandled error in verify-payment:', err);
    return new Response(JSON.stringify({ ok: false, message: err.message }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
