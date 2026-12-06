const http = require('http');
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');

// Load environment variables from .env if present
const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const envContent = fs.readFileSync(envPath, 'utf8');
  envContent.split('\n').forEach(line => {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#')) {
      const idx = trimmed.indexOf('=');
      if (idx !== -1) {
        const key = trimmed.substring(0, idx).trim();
        const val = trimmed.substring(idx + 1).trim();
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  });
}

// Ensure defaults
if (!process.env.SFX_LIBRARY_DRIVE_URL) {
  process.env.SFX_LIBRARY_DRIVE_URL = 'https://drive.google.com/file/d/1rF1f3KEKSpri1KoZqP8SCv-Q0-NYxvGD/view?usp=sharing';
}
if (!process.env.SFX_LIBRARY_DRIVE_FILE_ID) {
  process.env.SFX_LIBRARY_DRIVE_FILE_ID = '1rF1f3KEKSpri1KoZqP8SCv-Q0-NYxvGD';
}
if (!process.env.PRICE_INR) {
  process.env.PRICE_INR = '199';
}

// Serverless API handlers
const createOrderHandler = require('./api/create-order');
const apiHandlers = {
  '/api/create-order': createOrderHandler,
  '/api/create-india-order': createOrderHandler.createIndiaOrder,
  '/api/create-international-order': createOrderHandler.createInternationalOrder,
  '/api/verify-payment': require('./api/verify-payment'),
  '/api/payment-webhook': require('./api/payment-webhook'),
  '/api/download': require('./api/download'),
  '/api/library-download': require('./api/library-download'),
  '/api/refund': require('./api/refund'),
  '/api/customer-portal': require('./api/customer-portal'),
  '/api/offer': require('./api/offer'),
  '/api/health': require('./api/health')
};

const PORT = process.env.PORT || 3000;
const MIME_TYPES = {
  '.html': 'text/html',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.wav': 'audio/wav',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.zip': 'application/zip',
  '.zxp': 'application/octet-stream',
  '.pdf': 'application/pdf'
};

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

// In-memory sliding-window IP rate limiter for /api/* (60 requests / 60s per IP)
const API_RATE_WINDOW_MS = 60 * 1000;
const API_RATE_MAX = 60;
const apiRateBuckets = new Map();
function checkLocalApiRateLimit(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'local').split(',')[0].trim();
  const now = Date.now();
  const arr = (apiRateBuckets.get(ip) || []).filter(ts => now - ts < API_RATE_WINDOW_MS);
  if (arr.length >= API_RATE_MAX) {
    apiRateBuckets.set(ip, arr);
    return false;
  }
  arr.push(now);
  apiRateBuckets.set(ip, arr);
  return true;
}

const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://checkout.razorpay.com https://cdn.jsdelivr.net https://esm.sh",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https: http:",
  "media-src 'self' blob: https:",
  "frame-src 'self' https://api.razorpay.com https://checkout.razorpay.com https://www.youtube-nocookie.com https://www.youtube.com",
  "connect-src 'self' https://wyjazmiihwjlrkggeeez.supabase.co https://api.razorpay.com https://lumberjack.razorpay.com https://raw.githubusercontent.com",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'self'"
].join('; ');

const server = http.createServer((req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Content-Security-Policy', CSP_HEADER);
  if (req.headers['x-forwarded-proto'] === 'https') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  const [reqPath] = req.url.split('?');
  const cleanPath = decodeURI(reqPath);

  // 1. Route API requests to Serverless handlers
  if (cleanPath.startsWith('/api/')) {
    if (!checkLocalApiRateLimit(req)) {
      res.statusCode = 429;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: false, code: 'RATE_LIMITED', message: 'Too many requests. Please slow down.' }));
    }
    const handler = apiHandlers[cleanPath] || apiHandlers[cleanPath.replace(/\/$/, '')];
    if (handler) {
      let bodyData = '';
      let bodyBytes = 0;
      let aborted = false;
      req.on('data', chunk => {
        if (aborted) return;
        bodyBytes += chunk.length;
        if (bodyBytes > MAX_BODY_BYTES) {
          aborted = true;
          res.statusCode = 413;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ ok: false, message: 'Payload Too Large' }));
          req.destroy();
          return;
        }
        bodyData += chunk;
      });
      req.on('end', async () => {
        if (aborted) return;
        req.rawBody = bodyData;
        try {
          if (bodyData && req.headers['content-type']?.includes('application/json')) {
            req.body = JSON.parse(bodyData);
          } else {
            req.body = bodyData;
          }
        } catch (e) {
          req.body = bodyData;
        }

        try {
          await handler(req, res);
        } catch (handlerErr) {
          console.error(`API Error on ${cleanPath}:`, handlerErr);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: false, message: 'Internal server error.' }));
          }
        }
      });
      return;
    } else {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ ok: false, message: 'API Route Not Found' }));
    }
  }

  // 1.5. Direct Latest ZXP & Temporary Auto-Download Tab (public single-installer endpoint)
  if (cleanPath === '/downloads/latest.zxp') {
    const zxpPath = path.join(__dirname, 'downloads', 'latest.zxp');
    return fs.stat(zxpPath, (err, stats) => {
      if (err || !stats.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('404 Not Found');
      }
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': stats.size,
        'Content-Disposition': 'attachment; filename="latest.zxp"',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
        'Pragma': 'no-cache',
        'Expires': '0'
      });
      fs.createReadStream(zxpPath).pipe(res);
    });
  }
  if (cleanPath === '/downloads/auto.html') {
    const autoPath = path.join(__dirname, 'downloads', 'auto.html');
    return fs.readFile(autoPath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('404 Not Found');
      }
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
      });
      res.end(data);
    });
  }

  // Secure Download Gateway: NEVER serve other /downloads/ statically!
  if (cleanPath.startsWith('/downloads/')) {
    return apiHandlers['/api/download'](req, res);
  }

  // 1.55. Temporary Razorpay compliance: hide Audio Effects / SFX Library store page when feature flag is off
  if (process.env.ENABLE_AUDIO_EFFECTS_STORE !== 'true' && (cleanPath === '/library' || cleanPath === '/library.html')) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('404 Not Found');
  }

  // 1.6. Block direct static access to secrets, private storage, backend code, and tests
  const normalizedUrlPath = cleanPath.replace(/\\/g, '/');
  const pathSegments = normalizedUrlPath.split('/').filter(Boolean);
  const firstSegment = (pathSegments[0] || '').toLowerCase();
  const hasDotSegment = pathSegments.some(seg => seg.startsWith('.'));
  const blockedTopDirs = new Set(['private_storage', 'api', 'supabase', 'node_modules', 'sfx composer website']);
  const blockedRootFiles = new Set([
    'server.js', 'package.json', 'package-lock.json', 'netlify.toml',
    'bundle-manifest.js', 'generate-audio.js', 'start.bat', 'readme.md'
  ]);

  if (
    hasDotSegment ||
    blockedTopDirs.has(firstSegment) ||
    (pathSegments.length === 1 && (blockedRootFiles.has(firstSegment) || firstSegment.startsWith('test_')))
  ) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }

  // 2. Static File Serving & Clean URLs
  let filePath = path.resolve(__dirname, '.' + normalizedUrlPath);
  if (normalizedUrlPath === '/') {
    filePath = path.join(__dirname, 'index.html');
  }

  // Security: prevent directory traversal outside root
  const relPath = path.relative(__dirname, filePath);
  if (relPath.startsWith('..') || path.isAbsolute(relPath)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('Forbidden');
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      // Clean URLs fallback (e.g. /demo -> /demo.html)
      const htmlPath = filePath + '.html';
      if (fs.existsSync(htmlPath) && fs.statSync(htmlPath).isFile()) {
        filePath = htmlPath;
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        return res.end('404 Not Found');
      }
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    res.writeHead(200, {
      'Content-Type': contentType
    });

    fs.createReadStream(filePath).pipe(res);
  });
});

server.listen(PORT, () => {
  const url = `http://localhost:${PORT}`;
  const rzpId = process.env.RAZORPAY_KEY_ID || '';
  const rzpMode = rzpId.startsWith('rzp_live_') ? 'LIVE (configured)' : (rzpId.startsWith('rzp_test_') ? 'TEST (configured)' : 'Not configured');
  console.log(`\n======================================================`);
  console.log(`  SFX Composer Server running at: ${url}`);
  console.log(`  Razorpay Mode: ${rzpMode}`);
  console.log(`  API Endpoints Active: /api/create-order, /api/verify-payment, /api/payment-webhook, /api/health`);
  console.log(`======================================================\n`);
});
