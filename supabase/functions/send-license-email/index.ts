import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { verifyAdminRequest } from '../_shared/auth.ts';
import { readBoundedJson, logSecurityEvent } from '../_shared/security.ts';
import { sendLicenseEmailBrevo } from '../_shared/brevo.ts';

Deno.serve(async (req: Request) => {
  const corsHeaders = getCorsHeaders(req);
  const corsResponse = handleCors(req);
  if (corsResponse) return corsResponse;

  if (req.method !== 'POST') {
    return new Response(JSON.stringify({ ok: false, message: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  // Strictly require verified Admin or internal Service Key authorization
  // Prevents unauthenticated transactional email relay / phishing abuse
  const auth = await verifyAdminRequest(req);
  if (!auth.authorized) {
    await logSecurityEvent({
      req,
      event_type: 'unauthorized_email_relay_attempt',
      severity: 'high',
      endpoint: '/send-license-email',
      details: { reason: auth.error || 'unauthorized' }
    });
    return new Response(JSON.stringify({ ok: false, message: auth.error || 'Unauthorized' }), {
      status: auth.statusCode || 401,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }

  try {
    const parsed = await readBoundedJson(req, 16384);
    if (!parsed.ok) {
      return new Response(JSON.stringify({ ok: false, message: parsed.message }), {
        status: parsed.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }
    const body = parsed.data || {};
    const { email, license_key, name, order_id, payment_id } = body;

    if (!email || !license_key || typeof email !== 'string' || !email.includes('@')) {
      return new Response(JSON.stringify({ ok: false, message: 'Valid email and license_key are required' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    const cleanEmail = email.trim().toLowerCase();
    const result = await sendLicenseEmailBrevo({
      toEmail: cleanEmail,
      toName: typeof name === 'string' ? name.slice(0, 120) : '',
      licenseKey: String(license_key).trim(),
      orderId: order_id,
      paymentId: payment_id,
      isResend: true
    });

    if (!result.success) {
      return new Response(JSON.stringify({
        ok: false,
        sent: false,
        error: result.error
      }), {
        status: result.statusCode || 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({
      ok: true,
      sent: true,
      message_id: result.messageId
    }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    console.error('[send-license-email] Unhandled error:', err);
    return new Response(JSON.stringify({ ok: false, message: 'Internal email delivery error.' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  }
});
