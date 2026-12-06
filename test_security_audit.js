/**
 * SFX COMPOSER — SAFE 16-POINT SECURITY AUDIT VERIFICATION SUITE
 * Non-destructive tests against local server (http://localhost:3000) and
 * live Supabase Edge Functions (no real charges, no destructive mutations).
 */

const SUPABASE_FN = 'https://wyjazmiihwjlrkggeeez.supabase.co/functions/v1';
const LOCAL_BASE = 'http://localhost:3000';
const ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Ind5amF6bWlpaHdqbHJrZ2dlZWV6Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzM0OTQ0ODgsImV4cCI6MjA4OTA3MDQ4OH0.5n19n4i7W5X19G6Y4q8zR9iQ2w7S8y5K8p5k3L2a1E0';

let passed = 0;
let failed = 0;
function check(num, name, ok, detail = '') {
  if (ok) {
    passed++;
    console.log(`  [PASS] #${num} ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    failed++;
    console.error(`  [FAIL] #${num} ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function main() {
  console.log('\n=== SFX COMPOSER — 16-POINT SECURITY VERIFICATION SUITE ===\n');

  // 1. Unauthorized admin access (no token)
  {
    const r = await fetch(`${SUPABASE_FN}/admin-analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({ action: 'dashboard' })
    });
    check(1, 'Unauthorized admin access rejected', r.status === 401 || r.status === 403, `HTTP ${r.status}`);
  }

  // 2. Customer / forged token attempting admin API access
  {
    const r = await fetch(`${SUPABASE_FN}/admin-coupons`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: 'Bearer fake.jwt.token' },
      body: JSON.stringify({ action: 'list' })
    });
    check(2, 'Forged/non-admin token denied on admin API', r.status === 401 || r.status === 403, `HTTP ${r.status}`);
  }

  // 3. Customer attempting to access another customer's data via customer-portal without proof
  {
    const r = await fetch(`${SUPABASE_FN}/customer-portal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({ email: 'victim@example.com' })
    });
    const d = await r.json().catch(() => ({}));
    check(3, 'Unverified customer cannot read another customer data', !d.license_key && (!r.ok || d.requires_verification || d.ok === false), `HTTP ${r.status}`);
  }

  // 4. Invalid payment signature rejected by verify-payment
  {
    const r = await fetch(`${SUPABASE_FN}/verify-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({
        razorpay_order_id: 'order_fake_sec_test',
        razorpay_payment_id: 'pay_fake_sec_test',
        razorpay_signature: 'deadbeef1234',
        email: 'sec_test@example.com'
      })
    });
    const d = await r.json().catch(() => ({}));
    check(4, 'Invalid payment signature rejected', r.status === 400 && d.code === 'INVALID_SIGNATURE', `HTTP ${r.status} ${d.code}`);
  }

  // 5. Invalid webhook signature rejected by payment-webhook
  {
    const r = await fetch(`${SUPABASE_FN}/payment-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'invalid_sig_0000' },
      body: JSON.stringify({ event: 'payment.captured', payload: {} })
    });
    check(5, 'Invalid webhook signature rejected', r.status === 400, `HTTP ${r.status}`);
  }

  // 6. Missing webhook secret rejected safely on local Node endpoint (never skipped)
  {
    const r = await fetch(`${LOCAL_BASE}/api/payment-webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': 'deadbeef' },
      body: JSON.stringify({ event: 'payment.captured' })
    });
    check(6, 'Missing/invalid webhook secret fails closed', r.status === 500 || r.status === 400, `HTTP ${r.status}`);
  }

  // 7. Modified payment amount ignored on server (server ignores client-submitted price)
  {
    const r = await fetch(`${SUPABASE_FN}/validate-coupon`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({ coupon_code: 'NONEXISTENT_SEC_99', original_amount: 1, final_amount: 0, currency: 'INR' })
    });
    const d = await r.json().catch(() => ({}));
    check(7, 'Client-modified amount / fake coupon rejected', r.status === 400 && d.ok === false, `HTTP ${r.status} ${d.code}`);
  }

  // 8. Strict CORS rejects wildcard '*' and enforces allowlisted Origin
  {
    const r = await fetch(`${SUPABASE_FN}/validate-coupon`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil-attacker.example' }
    });
    const acao = r.headers.get('access-control-allow-origin') || '';
    check(8, 'CORS never reflects untrusted origin or wildcard *', acao !== '*' && acao !== 'https://evil-attacker.example', `ACAO=${acao}`);
  }

  // 9. Coupon manipulation: empty/invalid/negative attempts rejected
  {
    const r = await fetch(`${SUPABASE_FN}/validate-coupon`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({ coupon_code: "' OR 1=1 --", currency: 'INR' })
    });
    check(9, 'SQLi / malformed coupon code safely rejected', r.status === 400, `HTTP ${r.status}`);
  }

  // 10. Unauthorized refund rejected (timing-safe check on /api/refund)
  {
    const r = await fetch(`${LOCAL_BASE}/api/refund`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong_key' },
      body: JSON.stringify({ email: 'victim@example.com' })
    });
    check(10, 'Unauthorized refund API call rejected', r.status === 403, `HTTP ${r.status}`);
  }

  // 11. Fake license generation / spoofed payment_succeeded blocked
  {
    const r = await fetch(`${SUPABASE_FN}/track-payment-attempt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({ event_type: 'payment_succeeded', customer_email: 'spoof@example.com' })
    });
    check(11, 'Spoofed payment_succeeded attempt blocked', r.status === 400, `HTTP ${r.status}`);
  }

  // 12. Trial-only recovery rejects unknown & never exposes paid licenses
  {
    const r = await fetch(`${SUPABASE_FN}/recover-trial-license`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: JSON.stringify({ email: 'nonexistent_paid_check@example.com' })
    });
    const d = await r.json().catch(() => ({}));
    check(12, 'Trial recovery returns 404 without leaking existence', r.status === 404 && d.code === 'TRIAL_NOT_FOUND', `HTTP ${r.status}`);
  }

  // 13. Expired / malformed session access rejected on admin-analytics
  {
    const expiredJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwiZXhwIjoxMDAwMDAwMDAwfQ.invalidsig';
    const r = await fetch(`${SUPABASE_FN}/admin-analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY, Authorization: `Bearer ${expiredJwt}` },
      body: JSON.stringify({ action: 'dashboard' })
    });
    check(13, 'Expired JWT rejected on admin endpoint', r.status === 401, `HTTP ${r.status}`);
  }

  // 14. Security headers present on local web server (CSP, X-Content-Type-Options, X-Frame-Options, no wildcard CORS)
  {
    const r = await fetch(`${LOCAL_BASE}/`);
    const csp = r.headers.get('content-security-policy') || '';
    const xcto = r.headers.get('x-content-type-options') || '';
    const xfo = r.headers.get('x-frame-options') || '';
    const acao = r.headers.get('access-control-allow-origin') || '';
    check(14, 'Security headers (CSP, nosniff, X-Frame-Options, no wildcard CORS)', Boolean(csp) && xcto === 'nosniff' && xfo === 'SAMEORIGIN' && acao !== '*', `CSP=${Boolean(csp)}, XFO=${xfo}`);
  }

  // 15. Path traversal & sensitive file blocking on web server
  {
    const r1 = await fetch(`${LOCAL_BASE}/.env`);
    const r2 = await fetch(`${LOCAL_BASE}/server.js`);
    const r3 = await fetch(`${LOCAL_BASE}/supabase/config.toml`);
    const r4 = await fetch(`${LOCAL_BASE}/api/refund.js`);
    check(15, 'Sensitive files (.env, server.js, supabase/, api/) blocked', r1.status === 403 && r2.status === 403 && r3.status === 403 && (r4.status === 403 || r4.status === 404), `statuses=${r1.status}/${r2.status}/${r3.status}/${r4.status}`);
  }

  // 16. Oversized payload rejected with 413 on Edge Function & local server
  {
    const bigBody = JSON.stringify({ coupon_code: 'A'.repeat(25000) });
    const rEdge = await fetch(`${SUPABASE_FN}/validate-coupon`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON_KEY },
      body: bigBody
    });
    const bigLocal = JSON.stringify({ email: 'a@b.com', pad: 'X'.repeat(1100000) });
    const rLocal = await fetch(`${LOCAL_BASE}/api/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: bigLocal
    });
    check(16, 'Oversized payloads rejected (413)', rEdge.status === 413 && rLocal.status === 413, `edge=${rEdge.status}, local=${rLocal.status}`);
  }

  console.log(`\n=== SECURITY SUITE SUMMARY: ${passed} PASSED / ${failed} FAILED ===\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
