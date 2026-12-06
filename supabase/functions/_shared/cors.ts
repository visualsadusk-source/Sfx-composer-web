/**
 * supabase/functions/_shared/cors.ts
 * Strict Origin-Allowlisted CORS for SFX Composer Edge Functions.
 * Never returns wildcard '*' on authenticated or payment endpoints.
 */

const ALLOWED_ORIGINS = new Set([
  'https://sfxcomposer.in',
  'https://www.sfxcomposer.in',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://localhost:3100',
  'http://127.0.0.1:3100'
]);

const BASE_HEADERS = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Vary': 'Origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};

export function getCorsHeaders(req?: Request): Record<string, string> {
  const origin = (req?.headers?.get('origin') || '').trim();
  const allowedOrigin = ALLOWED_ORIGINS.has(origin) ? origin : 'https://sfxcomposer.in';
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    ...BASE_HEADERS
  };
}

// Safe default export (production origin, never wildcard '*')
export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': 'https://sfxcomposer.in',
  ...BASE_HEADERS
};

export function handleCors(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 204, headers: getCorsHeaders(req) });
  }
  return null;
}
