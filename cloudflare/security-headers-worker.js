/**
 * cloudflare/security-headers-worker.js
 *
 * Cloudflare Worker to enforce strict HTTP security headers at the edge
 * for sfxcomposer.in (GitHub Pages does not natively support custom headers).
 *
 * Deploy via Cloudflare Dashboard -> Workers & Pages -> Route: sfxcomposer.in/*
 */

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://challenges.cloudflare.com https://cdn.jsdelivr.net https://esm.sh",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://challenges.cloudflare.com https://www.youtube-nocookie.com https://www.youtube.com",
  "connect-src 'self' https://wyjazmiihwjlrkggeeez.supabase.co https://api.razorpay.com https://lumberjack.razorpay.com https://challenges.cloudflare.com https://raw.githubusercontent.com",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'"
].join('; ');

export default {
  async fetch(request) {
    const url = new URL(request.url);

    // Block direct access to source maps or dotfiles at the edge
    if (url.pathname.endsWith('.map') || url.pathname.split('/').some(seg => seg.startsWith('.'))) {
      return new Response('Forbidden', { status: 403 });
    }

    const response = await fetch(request);
    const headers = new Headers(response.headers);

    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    headers.set('Content-Security-Policy', CSP);
    headers.set('X-Frame-Options', 'DENY');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self "https://checkout.razorpay.com")');
    headers.set('X-Permitted-Cross-Domain-Policies', 'none');
    headers.delete('X-Powered-By');

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    });
  }
};
