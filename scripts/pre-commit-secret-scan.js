#!/usr/bin/env node
/**
 * scripts/pre-commit-secret-scan.js
 * Blocks commits / CI builds containing hardcoded secrets or .map source maps.
 * Install as git pre-commit hook:
 *   cp scripts/pre-commit-secret-scan.js .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit
 */

const fs = require('fs');
const path = require('path');

const PATTERNS = [
  { name: 'Supabase Secret Key (sb_secret_)', re: /sb_secret_[A-Za-z0-9_-]{12,}/ },
  { name: 'Razorpay Key Secret', re: /RAZORPAY_KEY_SECRET\s*=\s*['"](?!your_|placeholder|example|test_|dummy|changeme)[A-Za-z0-9_\/+=.-]{14,}['"]/ },
  { name: 'Razorpay Webhook Secret', re: /RAZORPAY_WEBHOOK_SECRET\s*=\s*['"](?!your_|placeholder|example|test_|dummy|changeme)[A-Za-z0-9_\/+=.-]{14,}['"]/ },
  { name: 'Private Key Block', re: /-----BEGIN (RSA |EC )?PRIVATE KEY-----/ },
  { name: 'Legacy Supabase service_role JWT', re: /eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9\.[A-Za-z0-9_-]{40,}\.[A-Za-z0-9_-]{20,}/ }
];

const IGNORE_DIRS = new Set(['node_modules', '.git', 'dist', 'private_storage']);
let violations = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir)) {
    if (IGNORE_DIRS.has(entry) || entry === '.env' || entry.startsWith('.env.')) continue;
    const full = path.join(dir, entry);
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      walk(full);
    } else {
      if (entry.endsWith('.map')) {
        violations.push(`Source map found: ${path.relative(process.cwd(), full)}`);
        continue;
      }
      if (!/\.(js|ts|html|json|sql|toml|yml|yaml|md)$/.test(entry)) continue;
      const content = fs.readFileSync(full, 'utf8');
      for (const p of PATTERNS) {
        const m = content.match(p.re);
        if (!m) continue;
        if (p.name.includes('JWT')) {
          try {
            const payload = JSON.parse(Buffer.from(m[0].split('.')[1], 'base64').toString('utf8'));
            if (payload.role !== 'service_role') continue;
          } catch {
            continue;
          }
        }
        violations.push(`${p.name} detected in ${path.relative(process.cwd(), full)}`);
      }
    }
  }
}

walk(process.cwd());

if (violations.length > 0) {
  console.error('\n[SECURITY BLOCK] Secret or source-map violation(s) detected:\n');
  for (const v of violations) console.error('  - ' + v);
  console.error('\nRemove secrets/source maps before committing.\n');
  process.exit(1);
} else {
  console.log('[OK] Secret & source-map scan passed (0 violations).');
}
