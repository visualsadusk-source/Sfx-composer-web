import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { getSupabaseSecretKey } from './supabase-admin.ts';
import { constantTimeEqual } from './crypto.ts';
import { logSecurityEvent } from './security.ts';

export interface AdminAuthResult {
  authorized: boolean;
  user?: any;
  email?: string;
  error?: string;
  statusCode?: number;
  status?: number;
}

function isServiceRoleToken(token: string, serviceKey: string): boolean {
  return Boolean(serviceKey && token && constantTimeEqual(token, serviceKey));
}

function isLegacyServiceRoleJwt(token: string): boolean {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const payload = JSON.parse(atob(padded));
    return payload && payload.role === 'service_role' && !payload.sub;
  } catch {
    return false;
  }
}

/**
 * Validates whether the incoming request is authorized to perform admin operations.
 * Accepts either:
 *  1. Modern Supabase Secret Key (sb_secret_...) for authorized maintenance/CLI access
 *  2. Authenticated Admin User Access Token (JWT verified via Supabase Auth + server-side admin check)
 */
export async function verifyAdminRequest(req: Request): Promise<AdminAuthResult> {
  const authHeader = req.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'Missing or malformed Authorization header. Please sign in to the Admin Portal.'
    };
  }

  const token = authHeader.substring(7).trim();
  const serviceKey = getSupabaseSecretKey();
  const supabaseUrl = Deno.env.get('SUPABASE_URL') || '';

  // Reject disabled legacy service_role JWTs explicitly with a clear message
  if (isLegacyServiceRoleJwt(token)) {
    return {
      authorized: false,
      statusCode: 401,
      error: 'Legacy service_role API keys are disabled. Please sign in with your administrator email & password or use a modern Supabase secret key (sb_secret_...).'
    };
  }

  // 1. Modern secret key match (for authorized maintenance or internal CLI scripts)
  if (isServiceRoleToken(token, serviceKey)) {
    return {
      authorized: true,
      user: { email: 'service_role@system.internal', role: 'service_role' }
    };
  }

  if (!supabaseUrl) {
    return {
      authorized: false,
      statusCode: 500,
      error: 'SUPABASE_URL environment variable is not configured on the server.'
    };
  }

  // 2. Validate Supabase Auth user token
  const supabase = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  const { data: userData, error: userError } = await supabase.auth.getUser(token);
  if (userError || !userData?.user) {
    const errMsg = String(userError?.message || '');
    if (errMsg.toLowerCase().includes('legacy api keys are disabled')) {
      return {
        authorized: false,
        statusCode: 500,
        error: 'Server configuration error: Edge Function could not resolve a modern Supabase secret key.'
      };
    }
    return {
      authorized: false,
      statusCode: 401,
      error: 'Invalid or expired session token. Please sign in again.'
    };
  }

  const user = userData.user;
  const userEmail = (user.email || '').trim().toLowerCase();

  // 3. Verify Admin Authorization
  const adminEmailsRaw = Deno.env.get('ADMIN_EMAILS') || '';
  const adminEmails = adminEmailsRaw
    .split(',')
    .map((e: string) => e.trim().toLowerCase())
    .filter(Boolean);

  let isAuthorized = false;

  // A. Check against ADMIN_EMAILS secret
  if (userEmail && adminEmails.includes(userEmail)) {
    isAuthorized = true;
  }

  // B. Check server-controlled app_metadata only (never user_metadata, which is user-editable)
  if (
    user.app_metadata?.role === 'admin' ||
    user.app_metadata?.role === 'service_role' ||
    user.app_metadata?.is_admin === true
  ) {
    isAuthorized = true;
  }

  // C. Check sfx_admins table in Supabase
  if (!isAuthorized && userEmail) {
    try {
      const { data: adminRow } = await supabase
        .from('sfx_admins')
        .select('id')
        .ilike('email', userEmail)
        .maybeSingle();
      if (adminRow) {
        isAuthorized = true;
      }
    } catch (e) {
      console.warn('Error checking sfx_admins table:', e);
    }
  }

  if (!isAuthorized) {
    await logSecurityEvent({
      req,
      event_type: 'unauthorized_admin_access',
      severity: 'high',
      actor_email: userEmail || null,
      endpoint: new URL(req.url).pathname,
      details: { reason: 'authenticated_non_admin_denied' }
    });
    return {
      authorized: false,
      statusCode: 403,
      status: 403,
      error: 'Access denied. Administrator privileges are required.'
    };
  }

  return {
    authorized: true,
    user: user,
    email: userEmail
  };
}
