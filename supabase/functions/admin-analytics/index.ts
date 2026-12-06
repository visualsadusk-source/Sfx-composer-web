/**
 * supabase/functions/admin-analytics/index.ts
 *
 * Admin-Only Real-Time Sales, Revenue, Payment Management, Conversion Funnel,
 * Customer Insights, Refund Tracking, and Historical Razorpay Reconciliation API.
 *
 * Protected by verifyAdminRequest() — zero public access.
 * Strictly separates LIVE vs TEST vs UNKNOWN transactions so real revenue
 * NEVER includes test payments, failed/pending orders, duplicates, or refunded amounts.
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { verifyAdminRequest } from '../_shared/auth.ts';
import { readBoundedJson, logSecurityEvent } from '../_shared/security.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

function json(req: Request, data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function detectConfiguredRazorpayMode(): 'LIVE' | 'TEST' | 'UNCONFIGURED' {
  const keyId = (Deno.env.get('RAZORPAY_KEY_ID') || '').trim();
  const keySecret = (Deno.env.get('RAZORPAY_KEY_SECRET') || '').trim();
  if (!keyId || !keySecret) return 'UNCONFIGURED';
  if (keyId.startsWith('rzp_live_')) return 'LIVE';
  if (keyId.startsWith('rzp_test_')) return 'TEST';
  return 'UNCONFIGURED';
}

function normalizeStatus(row: any): string {
  const raw = String(row.payment_status || '').trim().toLowerCase();
  const refundStatus = String(row.refund_status || '').trim().toLowerCase();
  const refundedAmt = Number(row.refunded_amount || 0);
  const amt = Number(row.amount || 0);

  if (raw === 'refunded' || refundStatus === 'full' || (refundedAmt > 0 && amt > 0 && refundedAmt >= amt)) {
    return 'REFUNDED';
  }
  if (raw === 'partially_refunded' || refundStatus === 'partial' || refundedAmt > 0) {
    return 'PARTIALLY REFUNDED';
  }
  if (raw === 'completed' || raw === 'captured' || raw === 'paid' || raw === 'success' || raw === 'successful') {
    return 'SUCCESSFUL';
  }
  if (raw === 'failed' || raw === 'error') return 'FAILED';
  if (raw === 'cancelled' || raw === 'canceled') return 'CANCELLED';
  if (raw === 'pending' || raw === 'authorized') return 'PENDING';
  if (raw === 'created' || raw === 'attempted') return 'CREATED';
  return 'UNKNOWN';
}

function normalizeEnv(row: any): 'LIVE' | 'TEST' | 'UNKNOWN' {
  const env = String(row.environment || '').trim().toUpperCase();
  if (env === 'LIVE') return 'LIVE';
  if (env === 'TEST') return 'TEST';
  // Conservative synthetic test check (never guesses LIVE!)
  const email = String(row.customer_email || '').toLowerCase();
  const orderId = String(row.provider_order_id || '').toLowerCase();
  const payId = String(row.provider_payment_id || '').toLowerCase();
  if (
    email.endsWith('@example.com') ||
    email.startsWith('test_') ||
    email.startsWith('verify_') ||
    orderId.startsWith('order_test') ||
    payId.startsWith('pay_test')
  ) {
    return 'TEST';
  }
  return 'UNKNOWN';
}

function isRevenueEligible(normStatus: string, row: any): boolean {
  if (normStatus !== 'SUCCESSFUL' && normStatus !== 'PARTIALLY REFUNDED') return false;
  // Must have a verified payment ID or completed_at timestamp
  return Boolean(row.provider_payment_id || row.completed_at);
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function computeDateWindow(range: string, fromStr?: string, toStr?: string): { startMs: number | null; endMs: number } {
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const r = String(range || '30d').toLowerCase();
  if (r === 'all') return { startMs: null, endMs: now };
  if (r === '7d') return { startMs: now - 7 * dayMs, endMs: now };
  if (r === '30d') return { startMs: now - 30 * dayMs, endMs: now };
  if (r === '90d') return { startMs: now - 90 * dayMs, endMs: now };
  if (r === 'year') {
    const startOfYear = new Date(new Date().getFullYear(), 0, 1).getTime();
    return { startMs: startOfYear, endMs: now };
  }
  if (r === 'custom') {
    const s = fromStr ? Date.parse(fromStr) : NaN;
    const e = toStr ? Date.parse(toStr) + dayMs - 1 : now;
    return {
      startMs: Number.isFinite(s) ? s : now - 30 * dayMs,
      endMs: Number.isFinite(e) ? e : now
    };
  }
  return { startMs: now - 30 * dayMs, endMs: now };
}

function toDayKey(isoOrMs: string | number): string {
  const d = new Date(isoOrMs);
  if (!Number.isFinite(d.getTime())) return '1970-01-01';
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req: Request) => {
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'POST' && req.method !== 'GET') {
    return json(req, { ok: false, message: 'Method not allowed.' }, 405);
  }

  const auth = await verifyAdminRequest(req);
  if (!auth.authorized) {
    await logSecurityEvent({
      req,
      event_type: 'unauthorized_admin_api',
      severity: 'high',
      endpoint: '/admin-analytics',
      details: { status: auth.statusCode || auth.status || 401 }
    });
    return json(req, { ok: false, code: 'UNAUTHORIZED', message: auth.error || 'Admin access required.' }, auth.statusCode || auth.status || 401);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  try {
    let body: any = {};
    if (req.method === 'POST') {
      const parsed = await readBoundedJson(req, 65536);
      if (!parsed.ok) return json(req, { ok: false, message: parsed.message }, parsed.status);
      body = parsed.data || {};
    }
    const action = String(body?.action || 'dashboard').trim().toLowerCase();

    if (action === 'security_logs') {
      const { data: logs, error: lErr } = await supabase
        .from('security_audit_logs')
        .select('id, event_type, severity, actor_email, endpoint, details, created_at')
        .order('created_at', { ascending: false })
        .limit(60);
      if (lErr) return json(req, { ok: false, message: 'Unable to load security logs.' }, 500);
      return json(req, { ok: true, logs: logs || [] });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ACTION 1: FULL SALES & PAYMENT ANALYTICS DASHBOARD
    // ═══════════════════════════════════════════════════════════════════════
    if (action === 'dashboard') {
      const envFilter = String(body?.environment || 'ALL').trim().toUpperCase();
      const range = String(body?.range || '30d').trim().toLowerCase();
      const { startMs, endMs } = computeDateWindow(range, body?.from, body?.to);

      const [ordersRes, licensesRes, attemptsRes, logsRes] = await Promise.all([
        supabase
          .from('payment_orders')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(5000),
        supabase
          .from('licenses')
          .select('id, customer_email, status, license_type, created_at, max_devices')
          .order('created_at', { ascending: false })
          .limit(5000),
        supabase
          .from('payment_attempts')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(5000),
        supabase
          .from('payment_reconciliation_logs')
          .select('*')
          .order('started_at', { ascending: false })
          .limit(30)
      ]);

      const rawOrders = ordersRes.data || [];
      const rawLicenses = licensesRes.data || [];
      const rawAttempts = attemptsRes.data || [];
      const reconciliationLogs = logsRes.data || [];

      // Map licenses by ID and email for quick status lookup
      const licenseById = new Map<string, any>();
      const paidLicensesByEmail = new Map<string, any[]>();
      for (const lic of rawLicenses) {
        if (lic.id) licenseById.set(String(lic.id), lic);
        const em = String(lic.customer_email || '').trim().toLowerCase();
        if (em && String(lic.license_type || 'paid').toLowerCase() !== 'trial') {
          if (!paidLicensesByEmail.has(em)) paidLicensesByEmail.set(em, []);
          paidLicensesByEmail.get(em)!.push(lic);
        }
      }

      // Enrich all transactions with authoritative status & environment
      const allTransactions = rawOrders.map((row: any) => {
        const normStatus = normalizeStatus(row);
        const env = normalizeEnv(row);
        const email = String(row.customer_email || '').trim().toLowerCase();
        const lic = row.license_id ? licenseById.get(String(row.license_id)) : (paidLicensesByEmail.get(email)?.[0] || null);
        const amountPaid = Number(row.amount || 0);
        const originalPrice = Number(row.original_amount ?? amountPaid);
        const discountAmt = Number(row.discount_amount || 0);
        const refundedAmt = Number(row.refunded_amount || 0);
        const netAmt = Math.max(0, round2(amountPaid - refundedAmt));

        return {
          id: row.id,
          customer_id: row.customer_id || (email ? `CUST-${email.split('@')[0].slice(0, 6).toUpperCase()}` : '—'),
          customer_name: row.customer_name || '—',
          customer_email: email || '—',
          product_id: row.product_id || 'sfx_composer_bundle',
          product_name: row.product_name || 'SFX Composer Ultimate Bundle',
          original_price: round2(originalPrice),
          coupon_code: row.coupon_code || null,
          discount_amount: round2(discountAmt),
          actual_amount_paid: round2(amountPaid),
          refunded_amount: round2(refundedAmt),
          net_amount: netAmt,
          currency: String(row.currency || 'INR').toUpperCase(),
          payment_method: row.payment_method || 'razorpay',
          provider_payment_id: row.provider_payment_id || null,
          provider_order_id: row.provider_order_id || null,
          razorpay_refund_id: row.razorpay_refund_id || null,
          refund_status: row.refund_status || null,
          failure_reason: row.failure_reason || null,
          raw_status: row.payment_status || 'unknown',
          status: normStatus,
          environment: env,
          license_id: row.license_id || lic?.id || null,
          license_status: lic ? String(lic.status || 'active').toUpperCase() : (normStatus === 'SUCCESSFUL' ? 'ISSUED' : 'NONE'),
          created_at: row.created_at,
          completed_at: row.completed_at || null,
          updated_at: row.updated_at || row.created_at,
          revenue_eligible: isRevenueEligible(normStatus, row)
        };
      });

      // ── 1. LIVE SALES OVERVIEW KPIs (STRICTLY VERIFIED LIVE ONLY FOR REAL REVENUE) ──
      const liveRevenueRows = allTransactions.filter(t => t.environment === 'LIVE' && t.revenue_eligible);
      const liveCustomerEmails = new Set(liveRevenueRows.map(t => t.customer_email).filter(e => e && e !== '—'));
      const totalRealRevenue = round2(liveRevenueRows.reduce((s, t) => s + t.net_amount, 0));
      const grossLiveRevenue = round2(liveRevenueRows.reduce((s, t) => s + t.actual_amount_paid, 0));
      const totalRefundedLive = round2(
        allTransactions
          .filter(t => t.environment === 'LIVE' && (t.refunded_amount > 0 || t.status === 'REFUNDED' || t.status === 'PARTIALLY REFUNDED'))
          .reduce((s, t) => s + (t.refunded_amount > 0 ? t.refunded_amount : t.actual_amount_paid), 0)
      );
      const totalRefundedAll = round2(
        allTransactions
          .filter(t => t.refunded_amount > 0 || t.status === 'REFUNDED' || t.status === 'PARTIALLY REFUNDED')
          .reduce((s, t) => s + (t.refunded_amount > 0 ? t.refunded_amount : t.actual_amount_paid), 0)
      );

      const liveOverview = {
        total_real_revenue: totalRealRevenue,
        gross_live_revenue: grossLiveRevenue,
        total_successful_live_payments: liveRevenueRows.length,
        total_failed_payments: allTransactions.filter(t => t.status === 'FAILED').length,
        total_pending_payments: allTransactions.filter(t => t.status === 'PENDING' || t.status === 'CREATED').length,
        total_refunded_amount: totalRefundedLive,
        total_refunded_all_envs: totalRefundedAll,
        total_active_paying_customers: liveCustomerEmails.size,
        total_licenses_sold: liveRevenueRows.filter(t => t.license_id || t.license_status === 'ACTIVE' || t.license_status === 'ISSUED').length,
        total_test_transactions: allTransactions.filter(t => t.environment === 'TEST').length,
        total_unknown_transactions: allTransactions.filter(t => t.environment === 'UNKNOWN').length,
        total_all_transactions: allTransactions.length,
        razorpay_mode: detectConfiguredRazorpayMode()
      };

      // ── 2. ENVIRONMENT-FILTERED & DATE-FILTERED TRANSACTIONS FOR ANALYTICS ──
      const envTransactions = envFilter === 'ALL'
        ? allTransactions
        : allTransactions.filter(t => t.environment === envFilter);

      const rangedTransactions = envTransactions.filter(t => {
        const ts = Date.parse(t.created_at || '');
        if (!Number.isFinite(ts)) return true;
        if (startMs !== null && ts < startMs) return false;
        if (ts > endMs) return false;
        return true;
      });

      // Revenue Analytics (strictly verified revenue_eligible rows; if envFilter === 'ALL', exclude TEST from revenue!)
      const revenuePool = rangedTransactions.filter(t => {
        if (!t.revenue_eligible) return false;
        if (envFilter === 'ALL' && t.environment === 'TEST') return false;
        return true;
      });

      const nowMs = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      const sumSince = (sinceMs: number) => round2(
        envTransactions
          .filter(t => {
            if (!t.revenue_eligible) return false;
            if (envFilter === 'ALL' && t.environment === 'TEST') return false;
            const ts = Date.parse(t.completed_at || t.created_at || '');
            return Number.isFinite(ts) && ts >= sinceMs;
          })
          .reduce((s, t) => s + t.net_amount, 0)
      );

      const grossRevenue = round2(revenuePool.reduce((s, t) => s + t.actual_amount_paid, 0));
      const refundsInRange = round2(
        rangedTransactions
          .filter(t => {
            if (envFilter === 'ALL' && t.environment === 'TEST') return false;
            return t.refunded_amount > 0 || t.status === 'REFUNDED' || t.status === 'PARTIALLY REFUNDED';
          })
          .reduce((s, t) => s + (t.refunded_amount > 0 ? t.refunded_amount : t.actual_amount_paid), 0)
      );
      const netRevenueAfterRefunds = round2(Math.max(0, grossRevenue - refundsInRange));
      const aov = revenuePool.length > 0 ? round2(netRevenueAfterRefunds / revenuePool.length) : 0;
      const totalCouponDiscounts = round2(revenuePool.reduce((s, t) => s + t.discount_amount, 0));
      const revenueFromCoupons = round2(revenuePool.filter(t => Boolean(t.coupon_code)).reduce((s, t) => s + t.net_amount, 0));
      const revenueWithoutCoupons = round2(revenuePool.filter(t => !t.coupon_code).reduce((s, t) => s + t.net_amount, 0));

      // Time-series bucket map for Revenue Chart
      const seriesMap = new Map<string, { date: string; gross: number; net: number; orders: number; refunds: number }>();
      for (const t of revenuePool) {
        const dk = toDayKey(t.completed_at || t.created_at);
        const cur = seriesMap.get(dk) || { date: dk, gross: 0, net: 0, orders: 0, refunds: 0 };
        cur.gross = round2(cur.gross + t.actual_amount_paid);
        cur.net = round2(cur.net + t.net_amount);
        cur.refunds = round2(cur.refunds + t.refunded_amount);
        cur.orders += 1;
        seriesMap.set(dk, cur);
      }
      const timeSeries = Array.from(seriesMap.values()).sort((a, b) => a.date.localeCompare(b.date));

      const revenueAnalytics = {
        environment: envFilter,
        range,
        daily_revenue: sumSince(nowMs - dayMs),
        weekly_revenue: sumSince(nowMs - 7 * dayMs),
        monthly_revenue: sumSince(nowMs - 30 * dayMs),
        yearly_revenue: sumSince(new Date(new Date().getFullYear(), 0, 1).getTime()),
        gross_revenue: grossRevenue,
        net_revenue_after_refunds: netRevenueAfterRefunds,
        refunds_in_range: refundsInRange,
        average_order_value: aov,
        total_coupon_discounts: totalCouponDiscounts,
        revenue_from_coupon_purchases: revenueFromCoupons,
        revenue_without_coupons: revenueWithoutCoupons,
        successful_orders_in_range: revenuePool.length,
        time_series: timeSeries
      };

      // ── 3. PAYMENT ATTEMPT TRACKING & CONVERSION FUNNEL ──
      const filteredAttempts = rawAttempts.filter((a: any) => {
        const env = String(a.environment || 'UNKNOWN').toUpperCase();
        if (envFilter !== 'ALL' && env !== envFilter) return false;
        const ts = Date.parse(a.created_at || '');
        if (Number.isFinite(ts)) {
          if (startMs !== null && ts < startMs) return false;
          if (ts > endMs) return false;
        }
        return true;
      });

      const eventCounts: Record<string, number> = {
        checkout_started: 0,
        order_created: 0,
        payment_attempted: 0,
        payment_succeeded: 0,
        payment_failed: 0,
        checkout_abandoned: 0,
        payment_verified: 0,
        license_generated: 0,
        refund_initiated: 0,
        refund_completed: 0,
        refund_failed: 0
      };
      for (const a of filteredAttempts) {
        const et = String(a.event_type || '').toLowerCase();
        if (et in eventCounts) eventCounts[et] += 1;
      }

      // Also include orders as floor for order_created / succeeded / failed when older orders predate payment_attempts
      const orderCreatedCount = Math.max(eventCounts.order_created, rangedTransactions.length);
      const succeededCount = Math.max(eventCounts.payment_succeeded, rangedTransactions.filter(t => t.revenue_eligible).length);
      const failedCount = Math.max(eventCounts.payment_failed, rangedTransactions.filter(t => t.status === 'FAILED').length);
      const checkoutInitiatedCount = Math.max(eventCounts.checkout_started, orderCreatedCount);
      const abandonedCount = eventCounts.checkout_abandoned;
      const conversionRate = checkoutInitiatedCount > 0
        ? round2((succeededCount / checkoutInitiatedCount) * 100)
        : 0;

      // Incomplete / Abandoned / Failed customer attempts list
      const succeededEmails = new Set(rangedTransactions.filter(t => t.revenue_eligible).map(t => t.customer_email));
      const incompleteAttempts = [
        ...filteredAttempts
          .filter((a: any) => ['checkout_abandoned', 'payment_failed', 'checkout_started'].includes(String(a.event_type)))
          .map((a: any) => ({
            id: a.id,
            customer_email: a.customer_email || 'Anonymous',
            customer_name: a.metadata?.customer_name || '—',
            event_type: a.event_type,
            provider_order_id: a.razorpay_order_id || null,
            amount: a.amount,
            currency: a.currency || 'INR',
            coupon_code: a.coupon_code || null,
            failure_reason: a.reason || null,
            environment: a.environment || 'UNKNOWN',
            created_at: a.created_at,
            later_converted: a.customer_email ? succeededEmails.has(String(a.customer_email).toLowerCase()) : false
          })),
        ...rangedTransactions
          .filter(t => t.status === 'FAILED' || t.status === 'PENDING' || t.status === 'CREATED')
          .map(t => ({
            id: t.id,
            customer_email: t.customer_email,
            customer_name: t.customer_name,
            event_type: t.status === 'FAILED' ? 'payment_failed' : 'order_created',
            provider_order_id: t.provider_order_id,
            amount: t.actual_amount_paid,
            currency: t.currency,
            coupon_code: t.coupon_code,
            failure_reason: t.failure_reason,
            environment: t.environment,
            created_at: t.created_at,
            later_converted: succeededEmails.has(t.customer_email)
          }))
      ]
        .sort((a, b) => Date.parse(b.created_at || '') - Date.parse(a.created_at || ''))
        .slice(0, 150);

      const funnel = {
        checkout_initiated: checkoutInitiatedCount,
        orders_created: orderCreatedCount,
        payment_attempts: Math.max(eventCounts.payment_attempted, succeededCount + failedCount),
        successful_payments: succeededCount,
        failed_payments: failedCount,
        abandoned_checkouts: abandonedCount,
        conversion_rate: conversionRate,
        events: eventCounts,
        incomplete_attempts: incompleteAttempts
      };

      // ── 4. REFUNDS LIST ──
      const refunds = envTransactions.filter(
        t => t.refunded_amount > 0 || t.status === 'REFUNDED' || t.status === 'PARTIALLY REFUNDED'
      );

      // ── 5. CUSTOMER SALES INSIGHTS ──
      const customerMap = new Map<string, any>();
      for (const t of envTransactions) {
        if (!t.customer_email || t.customer_email === '—') continue;
        if (envFilter === 'ALL' && t.environment === 'TEST') continue;
        const key = t.customer_email;
        if (!customerMap.has(key)) {
          customerMap.set(key, {
            customer_id: t.customer_id,
            email: key,
            name: t.customer_name !== '—' ? t.customer_name : '',
            total_purchases: 0,
            total_attempts: 0,
            total_spent: 0,
            total_refunded: 0,
            net_spent: 0,
            coupon_uses: 0,
            coupons_used: [] as string[],
            licenses_count: (paidLicensesByEmail.get(key) || []).length,
            first_purchase_date: null as string | null,
            last_purchase_date: null as string | null,
            orders: [] as any[]
          });
        }
        const c = customerMap.get(key)!;
        if (!c.name && t.customer_name && t.customer_name !== '—') c.name = t.customer_name;
        c.total_attempts += 1;
        c.orders.push(t);
        if (t.revenue_eligible) {
          c.total_purchases += 1;
          c.total_spent = round2(c.total_spent + t.actual_amount_paid);
          c.total_refunded = round2(c.total_refunded + t.refunded_amount);
          c.net_spent = round2(c.net_spent + t.net_amount);
          if (t.coupon_code) {
            c.coupon_uses += 1;
            if (!c.coupons_used.includes(t.coupon_code)) c.coupons_used.push(t.coupon_code);
          }
          const dt = t.completed_at || t.created_at;
          if (!c.last_purchase_date || Date.parse(dt) > Date.parse(c.last_purchase_date)) {
            c.last_purchase_date = dt;
          }
          if (!c.first_purchase_date || Date.parse(dt) < Date.parse(c.first_purchase_date)) {
            c.first_purchase_date = dt;
          }
        }
      }

      const payingCustomers = Array.from(customerMap.values())
        .filter(c => c.total_purchases > 0)
        .sort((a, b) => b.net_spent - a.net_spent);

      const customerInsights = {
        total_paying_customers: payingCustomers.length,
        first_time_customers: payingCustomers.filter(c => c.total_purchases === 1).length,
        repeat_customers: payingCustomers.filter(c => c.total_purchases > 1).length,
        customers: payingCustomers
      };

      return json(req, {
        ok: true,
        generated_at: new Date().toISOString(),
        live_overview: liveOverview,
        revenue_analytics: revenueAnalytics,
        funnel,
        transactions: allTransactions,
        refunds,
        customer_insights: customerInsights,
        reconciliation_logs: reconciliationLogs
      });
    }

    // ═══════════════════════════════════════════════════════════════════════
    // ACTION 2: HISTORICAL RAZORPAY RECONCILIATION (SYNC RAZORPAY PAYMENTS)
    // ═══════════════════════════════════════════════════════════════════════
    if (action === 'sync_razorpay') {
      const rzpKeyId = (Deno.env.get('RAZORPAY_KEY_ID') || '').trim();
      const rzpKeySecret = (Deno.env.get('RAZORPAY_KEY_SECRET') || '').trim();

      if (!rzpKeyId || !rzpKeySecret) {
        return json(req, {
          ok: false,
          code: 'MISSING_RAZORPAY_CREDENTIALS',
          message: 'RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be configured in Supabase secrets.'
        }, 500);
      }

      const syncEnv: 'LIVE' | 'TEST' = rzpKeyId.startsWith('rzp_live_') ? 'LIVE' : 'TEST';
      const basicAuth = 'Basic ' + btoa(`${rzpKeyId}:${rzpKeySecret}`);
      const maxPages = Math.min(Math.max(Number(body?.max_pages || 10), 1), 20);
      const pageSize = 100;

      // Create reconciliation log entry
      const { data: logRow } = await supabase
        .from('payment_reconciliation_logs')
        .insert({
          admin_email: auth.email || 'admin',
          environment: syncEnv,
          status: 'running'
        })
        .select('id')
        .single();
      const logId = logRow?.id || null;

      let fetchedPayments: any[] = [];
      let fetchedOrders: any[] = [];
      let recordsImported = 0;
      let recordsUpdated = 0;
      let recordsSkipped = 0;

      try {
        // 1. Fetch paginated payments from Razorpay
        for (let page = 0; page < maxPages; page++) {
          const skip = page * pageSize;
          const url = new URL('https://api.razorpay.com/v1/payments');
          url.searchParams.set('count', String(pageSize));
          url.searchParams.set('skip', String(skip));
          if (body?.from_unix) url.searchParams.set('from', String(body.from_unix));
          if (body?.to_unix) url.searchParams.set('to', String(body.to_unix));

          const res = await fetch(url.toString(), { headers: { Authorization: basicAuth } });
          if (!res.ok) {
            const errTxt = await res.text();
            throw new Error(`Razorpay /v1/payments error (${res.status}): ${errTxt.slice(0, 240)}`);
          }
          const data = await res.json();
          const items = Array.isArray(data?.items) ? data.items : [];
          fetchedPayments = fetchedPayments.concat(items);
          if (items.length < pageSize) break;
        }

        // 2. Fetch paginated orders from Razorpay (for orders with no payment attempt yet)
        for (let page = 0; page < Math.min(maxPages, 5); page++) {
          const skip = page * pageSize;
          const url = new URL('https://api.razorpay.com/v1/orders');
          url.searchParams.set('count', String(pageSize));
          url.searchParams.set('skip', String(skip));

          const res = await fetch(url.toString(), { headers: { Authorization: basicAuth } });
          if (!res.ok) break;
          const data = await res.json();
          const items = Array.isArray(data?.items) ? data.items : [];
          fetchedOrders = fetchedOrders.concat(items);
          if (items.length < pageSize) break;
        }

        // Load existing payment_orders for fast O(1) deduplication
        const { data: existingRows } = await supabase
          .from('payment_orders')
          .select('id, provider_order_id, provider_payment_id, payment_status, environment, refunded_amount, payment_method, customer_name')
          .limit(5000);

        const byOrderId = new Map<string, any>();
        const byPaymentId = new Map<string, any>();
        for (const r of (existingRows || [])) {
          if (r.provider_order_id) byOrderId.set(String(r.provider_order_id), r);
          if (r.provider_payment_id) byPaymentId.set(String(r.provider_payment_id), r);
        }

        // 3. Reconcile Payments first (highest fidelity: has method, status, refund, email, error)
        for (const p of fetchedPayments) {
          const pId = String(p.id || '').trim();
          const oId = String(p.order_id || '').trim() || `rzp_direct_${pId}`;
          const existing = byPaymentId.get(pId) || byOrderId.get(oId);

          const amountMajor = round2(Number(p.amount || 0) / 100);
          const refundedMajor = round2(Number(p.amount_refunded || 0) / 100);
          const currency = String(p.currency || 'INR').toUpperCase();
          const rzpStatus = String(p.status || '').toLowerCase();
          let mappedStatus = 'pending';
          if (rzpStatus === 'refunded' || (refundedMajor > 0 && refundedMajor >= amountMajor)) {
            mappedStatus = 'refunded';
          } else if (refundedMajor > 0) {
            mappedStatus = 'partially_refunded';
          } else if (rzpStatus === 'captured') {
            mappedStatus = 'completed';
          } else if (rzpStatus === 'failed') {
            mappedStatus = 'failed';
          } else if (rzpStatus === 'authorized') {
            mappedStatus = 'pending';
          } else if (rzpStatus === 'created') {
            mappedStatus = 'created';
          }

          const refundStatus = refundedMajor >= amountMajor && refundedMajor > 0
            ? 'full'
            : (refundedMajor > 0 ? 'partial' : (p.refund_status || null));

          const paymentMethod = String(p.method || 'razorpay').toLowerCase();
          const failureReason = p.error_description || p.error_reason || null;
          const notes = (p.notes && typeof p.notes === 'object') ? p.notes : {};
          const email = String(p.email || notes.customer_email || 'unknown@razorpay.local').trim().toLowerCase();
          const originalCreatedAt = p.created_at ? new Date(Number(p.created_at) * 1000).toISOString() : new Date().toISOString();

          if (existing) {
            const patch: Record<string, unknown> = {
              environment: syncEnv,
              payment_method: paymentMethod,
              provider_payment_id: pId,
              refunded_amount: refundedMajor,
              refund_status: refundStatus,
              failure_reason: failureReason,
              updated_at: new Date().toISOString()
            };
            // Update status if not already completed, or if refunded
            if (mappedStatus === 'refunded' || mappedStatus === 'partially_refunded' || existing.payment_status !== 'completed') {
              patch.payment_status = mappedStatus;
            }
            if (mappedStatus === 'completed' && !existing.completed_at) {
              patch.completed_at = originalCreatedAt;
            }

            const { error: updErr } = await supabase
              .from('payment_orders')
              .update(patch)
              .eq('id', existing.id);

            if (!updErr) {
              recordsUpdated += 1;
              byPaymentId.set(pId, { ...existing, ...patch });
              byOrderId.set(oId, { ...existing, ...patch });
            } else {
              recordsSkipped += 1;
            }
          } else {
            const origAmt = Number(notes.original_amount) || amountMajor;
            const discAmt = Number(notes.discount_amount) || Math.max(0, round2(origAmt - amountMajor));
            const insertRow = {
              customer_email: email,
              customer_name: notes.customer_name || null,
              payment_provider: 'razorpay',
              provider_order_id: oId,
              provider_payment_id: pId,
              amount: amountMajor,
              original_amount: origAmt,
              discount_amount: discAmt,
              coupon_code: notes.coupon_code || null,
              currency,
              payment_status: mappedStatus,
              environment: syncEnv,
              payment_method: paymentMethod,
              product_id: 'sfx_composer_bundle',
              product_name: notes.product || 'SFX Composer Ultimate Bundle',
              refunded_amount: refundedMajor,
              refund_status: refundStatus,
              failure_reason: failureReason,
              created_at: originalCreatedAt,
              completed_at: mappedStatus === 'completed' ? originalCreatedAt : null,
              updated_at: new Date().toISOString()
            };

            const { data: inserted, error: insErr } = await supabase
              .from('payment_orders')
              .insert(insertRow)
              .select('id')
              .single();

            if (!insErr && inserted) {
              recordsImported += 1;
              byPaymentId.set(pId, inserted);
              byOrderId.set(oId, inserted);
            } else {
              recordsSkipped += 1;
            }
          }
        }

        // 4. Reconcile Orders that had no payment record yet (abandoned/created orders)
        for (const o of fetchedOrders) {
          const oId = String(o.id || '').trim();
          if (!oId) continue;
          const existing = byOrderId.get(oId);
          if (existing) {
            if (existing.environment !== syncEnv) {
              await supabase
                .from('payment_orders')
                .update({ environment: syncEnv, updated_at: new Date().toISOString() })
                .eq('id', existing.id);
              recordsUpdated += 1;
            } else {
              recordsSkipped += 1;
            }
            continue;
          }

          const notes = (o.notes && typeof o.notes === 'object') ? o.notes : {};
          const amountMajor = round2(Number(o.amount || 0) / 100);
          const origAmt = Number(notes.original_amount) || amountMajor;
          const discAmt = Number(notes.discount_amount) || Math.max(0, round2(origAmt - amountMajor));
          const originalCreatedAt = o.created_at ? new Date(Number(o.created_at) * 1000).toISOString() : new Date().toISOString();
          const mappedStatus = o.status === 'paid' ? 'completed' : (o.status === 'attempted' ? 'pending' : 'created');

          const { data: inserted, error: insErr } = await supabase
            .from('payment_orders')
            .insert({
              customer_email: String(notes.customer_email || 'unknown@razorpay.local').trim().toLowerCase(),
              payment_provider: 'razorpay',
              provider_order_id: oId,
              amount: amountMajor,
              original_amount: origAmt,
              discount_amount: discAmt,
              coupon_code: notes.coupon_code || null,
              currency: String(o.currency || 'INR').toUpperCase(),
              payment_status: mappedStatus,
              environment: syncEnv,
              product_id: 'sfx_composer_bundle',
              product_name: notes.product || 'SFX Composer Ultimate Bundle',
              created_at: originalCreatedAt,
              updated_at: new Date().toISOString()
            })
            .select('id')
            .single();

          if (!insErr && inserted) {
            recordsImported += 1;
            byOrderId.set(oId, inserted);
          } else {
            recordsSkipped += 1;
          }
        }

        const totalFetched = fetchedPayments.length + fetchedOrders.length;
        const summary = `Synced ${syncEnv} Razorpay: ${fetchedPayments.length} payments & ${fetchedOrders.length} orders fetched (${recordsImported} imported, ${recordsUpdated} updated, ${recordsSkipped} unchanged).`;

        if (logId) {
          await supabase
            .from('payment_reconciliation_logs')
            .update({
              status: 'completed',
              orders_fetched: fetchedOrders.length,
              payments_fetched: fetchedPayments.length,
              records_imported: recordsImported,
              records_updated: recordsUpdated,
              skipped_duplicates: recordsSkipped,
              completed_at: new Date().toISOString()
            })
            .eq('id', logId);
        }

        return json(req, {
          ok: true,
          environment: syncEnv,
          payments_fetched: fetchedPayments.length,
          orders_fetched: fetchedOrders.length,
          records_fetched: totalFetched,
          records_imported: recordsImported,
          records_updated: recordsUpdated,
          records_skipped: recordsSkipped,
          summary
        });
      } catch (syncErr: any) {
        if (logId) {
          await supabase
            .from('payment_reconciliation_logs')
            .update({
              status: 'failed',
              error_message: syncErr?.message || String(syncErr),
              completed_at: new Date().toISOString()
            })
            .eq('id', logId);
        }
        return json(req, {
          ok: false,
          code: 'SYNC_FAILED',
          message: 'Razorpay reconciliation failed. Check server logs for details.'
        }, 502);
      }
    }

    return json(req, { ok: false, message: 'Unsupported action.' }, 400);
  } catch (err: any) {
    console.error('admin-analytics error:', err);
    return json(req, { ok: false, message: 'Internal server error.' }, 500);
  }
});
