// Shared numeric ID list parser for BM / Page / Pixel workbenches and multiline inputs.

const NUMERIC_ID_RE = /^\d+$/;

/**
 * Parse newline/comma/semicolon/whitespace-separated numeric IDs while preserving order,
 * deduplicating valid IDs, collecting invalid tokens, and reporting token counts.
 */
export function parseNumericIdList(raw) {
  const tokens = String(raw ?? '')
    .split(/[\s,，;；]+/)
    .map(item => item.trim())
    .filter(Boolean);
  const ids = [];
  const invalid = [];
  const seen = new Set();
  let duplicateCount = 0;

  for (const token of tokens) {
    if (!NUMERIC_ID_RE.test(token)) {
      if (!invalid.includes(token)) invalid.push(token);
      continue;
    }
    if (seen.has(token)) {
      duplicateCount += 1;
      continue;
    }
    seen.add(token);
    ids.push(token);
  }

  return {
    ids,
    invalid,
    duplicateCount,
    totalTokens: tokens.length
  };
}
