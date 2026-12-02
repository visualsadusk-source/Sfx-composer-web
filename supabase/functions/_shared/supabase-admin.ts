/**
 * Shared Supabase modern key resolver for Edge Functions.
 * Strictly prefers modern sb_secret_... keys from SUPABASE_SECRET_KEYS (supporting
 * JSON object, JSON array, nested key objects, comma-separated list, or raw string)
 * and SUPABASE_SECRET_KEY before falling back to SUPABASE_SERVICE_ROLE_KEY.
 */
function extractKeyWithPrefix(value: unknown, prefix: string): string {
  if (!value) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith(prefix)) return trimmed;
    if (trimmed.includes(',')) {
      for (const part of trimmed.split(',')) {
        const clean = part.trim();
        if (clean.startsWith(prefix)) return clean;
      }
    }
    return '';
  }
  if (Array.isArray(value)) {
    // Prefer entry named "default" if present
    for (const item of value) {
      if (item && typeof item === 'object' && (item as Record<string, unknown>).name === 'default') {
        const found = extractKeyWithPrefix(item, prefix);
        if (found) return found;
      }
    }
    for (const item of value) {
      const found = extractKeyWithPrefix(item, prefix);
      if (found) return found;
    }
    return '';
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.default === 'string' && obj.default.trim().startsWith(prefix)) {
      return obj.default.trim();
    }
    for (const field of ['api_key', 'key', 'secret', 'value']) {
      if (typeof obj[field] === 'string' && (obj[field] as string).trim().startsWith(prefix)) {
        return (obj[field] as string).trim();
      }
    }
    for (const val of Object.values(obj)) {
      const found = extractKeyWithPrefix(val, prefix);
      if (found) return found;
    }
  }
  return '';
}

function resolveKeyFromEnv(raw: string, prefix: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith(prefix)) return trimmed;
  try {
    const parsed = JSON.parse(trimmed);
    const extracted = extractKeyWithPrefix(parsed, prefix);
    if (extracted) return extracted;
  } catch {
    const extracted = extractKeyWithPrefix(trimmed, prefix);
    if (extracted) return extracted;
  }
  return '';
}

export function getSupabaseSecretKey(): string {
  const fromSecretKeys = resolveKeyFromEnv(Deno.env.get('SUPABASE_SECRET_KEYS') || '', 'sb_secret_');
  if (fromSecretKeys) return fromSecretKeys;

  const fromSingleSecret = resolveKeyFromEnv(Deno.env.get('SUPABASE_SECRET_KEY') || '', 'sb_secret_');
  if (fromSingleSecret) return fromSingleSecret;

  // Fallback only if modern secret keys are absent
  return (Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '').trim();
}

export function getSupabasePublishableKey(): string {
  const fromPubKeys = resolveKeyFromEnv(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '', 'sb_publishable_');
  if (fromPubKeys) return fromPubKeys;

  const fromSinglePub = resolveKeyFromEnv(Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '', 'sb_publishable_');
  if (fromSinglePub) return fromSinglePub;

  return (Deno.env.get('SUPABASE_ANON_KEY') || '').trim();
}
