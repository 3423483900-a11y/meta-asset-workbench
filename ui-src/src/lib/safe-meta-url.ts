const DEFAULT_NATIVE_META_URL = 'https://www.facebook.com/settings?tab=profile_access';
const ALLOWED_NATIVE_HOSTS = new Set(['www.facebook.com', 'business.facebook.com']);

export function sanitizeMetaNativeUrl(rawUrl: string | null | undefined): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return DEFAULT_NATIVE_META_URL;
  try {
    const parsed = new URL(rawUrl.trim());
    if (
      parsed.protocol === 'https:' &&
      ALLOWED_NATIVE_HOSTS.has(parsed.hostname.toLowerCase()) &&
      parsed.port === '' &&
      parsed.username === '' &&
      parsed.password === ''
    ) {
      return parsed.href;
    }
  } catch {
    // Fall back to default whitelisted URL.
  }
  return DEFAULT_NATIVE_META_URL;
}

export interface TextSegment {
  type: 'text' | 'link';
  text: string;
  href?: string;
}

export function splitWhitelistedMetaLinks(rawText: string | null | undefined): TextSegment[] {
  const raw = String(rawText ?? '');
  if (!raw) return [];
  const urlRe = /https?:\/\/[^\s<>'"\u3000-\u303f\uff00-\uffef]+/gi;
  const segments: TextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = urlRe.exec(raw)) !== null) {
    let candidate = match[0];
    let trailing = '';
    const punctMatch = /[.,;:!?)}\]]+$/.exec(candidate);
    if (punctMatch) {
      trailing = punctMatch[0];
      candidate = candidate.slice(0, -trailing.length);
    }
    if (match.index > lastIndex) {
      segments.push({ type: 'text', text: raw.slice(lastIndex, match.index) });
    }
    let safeUrl: string | null = null;
    try {
      const parsed = new URL(candidate);
      const host = parsed.hostname.toLowerCase();
      if (
        parsed.protocol === 'https:' &&
        ALLOWED_NATIVE_HOSTS.has(host) &&
        parsed.port === '' &&
        parsed.username === '' &&
        parsed.password === ''
      ) {
        safeUrl = parsed.href;
      }
    } catch {
      safeUrl = null;
    }
    if (safeUrl) {
      segments.push({ type: 'link', text: candidate, href: safeUrl });
    } else {
      segments.push({ type: 'text', text: candidate });
    }
    if (trailing) {
      segments.push({ type: 'text', text: trailing });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < raw.length) {
    segments.push({ type: 'text', text: raw.slice(lastIndex) });
  }
  return segments;
}
