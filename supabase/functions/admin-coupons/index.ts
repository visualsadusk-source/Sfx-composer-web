/**
 * supabase/functions/admin-coupons/index.ts
 *
 * Admin-Only Coupon & Discount Management + Analytics Edge Function.
 * Protected by verifyAdminRequest() — zero public access.
 * Supports: list (with analytics), create, update, toggle, delete (with redemption safeguard).
 */

import { getSupabaseSecretKey } from '../_shared/supabase-admin.ts';
import { getCorsHeaders, handleCors } from '../_shared/cors.ts';
import { verifyAdminRequest } from '../_shared/auth.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

let _activeReq: Request | undefined;
function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...getCorsHeaders(_activeReq), 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }
  });
}

function normalizeCode(raw: unknown): string {
  return String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');
}

function parseNullableNum(val: unknown): number | null {
  if (val === null || val === undefined || String(val).trim() === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function parseNullableInt(val: unknown): number | null {
  if (val === null || val === undefined || String(val).trim() === '') return null;
  const n = parseInt(String(val), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseNullableDate(val: unknown): string | null {
  if (!val || String(val).trim() === '') return null;
  const d = new Date(String(val));
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

function parseProducts(val: unknown): string[] {
  if (Array.isArray(val)) {
    const clean = val.map(v => String(v || '').trim().toLowerCase()).filter(Boolean);
    return clean.length ? clean : ['sfx_composer_bundle'];
  }
  if (typeof val === 'string' && val.trim()) {
    const clean = val.split(',').map(v => v.trim().toLowerCase()).filter(Boolean);
    return clean.length ? clean : ['sfx_composer_bundle'];
  }
  return ['sfx_composer_bundle'];
}

Deno.serve(async (req: Request) => {
  _activeReq = req;
  const corsResp = handleCors(req);
  if (corsResp) return corsResp;

  if (req.method !== 'POST' && req.method !== 'GET') {
    return json({ ok: false, message: 'Method not allowed.' }, 405);
  }

  const auth = await verifyAdminRequest(req);
  if (!auth.authorized) {
    return json({ ok: false, code: 'UNAUTHORIZED', message: auth.error || 'Admin access required.' }, auth.status || 401);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = getSupabaseSecretKey();
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  try {
    const body = req.method === 'POST' ? await req.json().catch(() => ({})) : {};
    const action = String(body?.action || 'list').trim().toLowerCase();

    // ── LIST + ANALYTICS ──
    if (action === 'list') {
      const [{ data: coupons, error: cErr }, { data: redemptions, error: rErr }] = await Promise.all([
        supabase.from('coupons').select('*').order('created_at', { ascending: false }).limit(250),
        supabase.from('coupon_redemptions').select('*').eq('status', 'completed').order('created_at', { ascending: false }).limit(500)
      ]);

      if (cErr) return json({ ok: false, message: cErr.message }, 500);
      if (rErr) return json({ ok: false, message: rErr.message }, 500);

      const list = coupons || [];
      const reds = redemptions || [];
      const activeCount = list.filter((c: any) => c.is_active).length;
      const totalDiscount = reds.reduce((acc: number, r: any) => acc + (Number(r.discount_amount) || 0), 0);
      const totalRevenue = reds.reduce((acc: number, r: any) => acc + (Number(r.final_amount) || 0), 0);
      const mostUsed = [...list]
        .filter((c: any) => (c.total_uses || 0) > 0)
        .sort((a: any, b: any) => (b.total_uses || 0) - (a.total_uses || 0))
        .slice(0, 5)
        .map((c: any) => ({ code: c.code, total_uses: c.total_uses, discount_type: c.discount_type, discount_value: c.discount_value }));

      return json({
        ok: true,
        coupons: list,
        recent_redemptions: reds.slice(0, 50),
        analytics: {
          total_coupons: list.length,
          active_coupons: activeCount,
          inactive_coupons: list.length - activeCount,
          total_redemptions: reds.length,
          total_discount_given: Number(totalDiscount.toFixed(2)),
          revenue_through_coupons: Number(totalRevenue.toFixed(2)),
          most_used_coupons: mostUsed
        }
      }, 200);
    }

    // ── CREATE ──
    if (action === 'create') {
      const code = normalizeCode(body.code);
      const discountType = body.discount_type === 'fixed' ? 'fixed' : 'percentage';
      const discountValue = Number(body.discount_value);

      if (code.length < 2 || code.length > 40) {
        return json({ ok: false, message: 'Coupon code must be 2-40 characters (letters, numbers, - or _).' }, 400);
      }
      if (!Number.isFinite(discountValue) || discountValue <= 0) {
        return json({ ok: false, message: 'Discount value must be greater than 0.' }, 400);
      }
      if (discountType === 'percentage' && discountValue > 100) {
        return json({ ok: false, message: 'Percentage discount cannot exceed 100%.' }, 400);
      }

      const payload = {
        code,
        discount_type: discountType,
        discount_value: Number(discountValue.toFixed(2)),
        max_discount: parseNullableNum(body.max_discount),
        min_purchase: parseNullableNum(body.min_purchase),
        starts_at: parseNullableDate(body.starts_at),
        expires_at: parseNullableDate(body.expires_at),
        max_uses: parseNullableInt(body.max_uses),
        max_uses_per_customer: parseNullableInt(body.max_uses_per_customer) ?? 1,
        applicable_products: parseProducts(body.applicable_products),
        description: String(body.description || '').trim() || null,
        is_active: body.is_active !== false
      };

      const { data, error } = await supabase.from('coupons').insert(payload).select('*').single();
      if (error) {
        const isDup = error.code === '23505';
        return json({ ok: false, message: isDup ? `Coupon code "${code}" already exists.` : error.message }, isDup ? 409 : 400);
      }
      return json({ ok: true, coupon: data }, 200);
    }

    // ── UPDATE ──
    if (action === 'update') {
      const id = String(body.id || '').trim();
      if (!id) return json({ ok: false, message: 'Coupon ID is required.' }, 400);

      const code = normalizeCode(body.code);
      const discountType = body.discount_type === 'fixed' ? 'fixed' : 'percentage';
      const discountValue = Number(body.discount_value);

      if (code.length < 2 || code.length > 40) {
        return json({ ok: false, message: 'Coupon code must be 2-40 characters.' }, 400);
      }
      if (!Number.isFinite(discountValue) || discountValue <= 0) {
        return json({ ok: false, message: 'Discount value must be greater than 0.' }, 400);
      }
      if (discountType === 'percentage' && discountValue > 100) {
        return json({ ok: false, message: 'Percentage discount cannot exceed 100%.' }, 400);
      }

      const updates = {
        code,
        discount_type: discountType,
        discount_value: Number(discountValue.toFixed(2)),
        max_discount: parseNullableNum(body.max_discount),
        min_purchase: parseNullableNum(body.min_purchase),
        starts_at: parseNullableDate(body.starts_at),
        expires_at: parseNullableDate(body.expires_at),
        max_uses: parseNullableInt(body.max_uses),
        max_uses_per_customer: parseNullableInt(body.max_uses_per_customer) ?? 1,
        applicable_products: parseProducts(body.applicable_products),
        description: String(body.description || '').trim() || null,
        is_active: Boolean(body.is_active),
        updated_at: new Date().toISOString()
      };

      const { data, error } = await supabase.from('coupons').update(updates).eq('id', id).select('*').single();
      if (error) {
        const isDup = error.code === '23505';
        return json({ ok: false, message: isDup ? `Coupon code "${code}" already exists.` : error.message }, isDup ? 409 : 400);
      }
      return json({ ok: true, coupon: data }, 200);
    }

    // ── TOGGLE ACTIVE ──
    if (action === 'toggle') {
      const id = String(body.id || '').trim();
      if (!id) return json({ ok: false, message: 'Coupon ID is required.' }, 400);
      const isActive = Boolean(body.is_active);
      const { data, error } = await supabase
        .from('coupons')
        .update({ is_active: isActive, updated_at: new Date().toISOString() })
        .eq('id', id)
        .select('*')
        .single();
      if (error) return json({ ok: false, message: error.message }, 400);
      return json({ ok: true, coupon: data }, 200);
    }

    // ── DELETE (with audit safeguard) ──
    if (action === 'delete') {
      const id = String(body.id || '').trim();
      if (!id) return json({ ok: false, message: 'Coupon ID is required.' }, 400);

      const { count } = await supabase
        .from('coupon_redemptions')
        .select('id', { count: 'exact', head: true })
        .eq('coupon_id', id);

      if ((count || 0) > 0) {
        return json({
          ok: false,
          code: 'COUPON_HAS_REDEMPTIONS',
          message: `Cannot delete coupon because it has ${count} recorded redemption(s). Deactivate it instead to preserve financial audit history.`
        }, 409);
      }

      const { error } = await supabase.from('coupons').delete().eq('id', id);
      if (error) return json({ ok: false, message: error.message }, 400);
      return json({ ok: true, deleted: true, id }, 200);
    }

    return json({ ok: false, message: 'Unknown action.' }, 400);
  } catch (err: any) {
    console.error('[ADMIN-COUPONS] Unhandled error:', err);
    return json({ ok: false, message: err?.message || 'Internal server error.' }, 500);
  }
});
