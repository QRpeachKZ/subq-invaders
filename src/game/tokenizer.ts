// Realistic BPE token estimator (cl100k / o200k style) for EN, RU, digits,
// emoji and punctuation. Not a perfect tokenizer — a deterministic,
// well-calibrated heuristic used for TRUE 4M real-token accounting and WPM.

const ALNUM_RUN = /[\p{L}\p{N}]+|[^\s\p{L}\p{N}]+|\s+/gu;

// Code-point ranges that behave like emoji under BPE (each costs ~3 tokens).
function isEmojiBase(cp: number): boolean {
  return (
    (cp >= 0x1f000 && cp <= 0x1faff) ||
    (cp >= 0x2600 && cp <= 0x27bf) ||
    (cp >= 0x2b00 && cp <= 0x2bff) ||
    (cp >= 0x2300 && cp <= 0x23ff) ||
    cp === 0x203c || cp === 0x2049 || cp === 0x2122 || cp === 0x2139
  );
}

// Joiners / modifiers that ride along with an emoji for free.
function isEmojiModifier(cp: number): boolean {
  return cp === 0xfe0f || cp === 0x200d || cp === 0x20e3 ||
    (cp >= 0x1f3fb && cp <= 0x1f3ff);
}

function tokensForLetterRun(run: string): number {
  // Split a mixed alphanumeric run into pure letter / digit segments so
  // digits get digit-style BPE pricing instead of letter pricing.
  const segments = run.match(/\p{N}+|\p{L}+/gu) ?? [run];
  let total = 0;
  for (const seg of segments) {
    if (/^\p{N}+$/u.test(seg)) {
      // cl100k/o200k typically pack ~3 digits per token.
      total += Math.max(1, Math.ceil(seg.length / 3));
      continue;
    }
    let latin = 0;
    let cyrillic = 0;
    let other = 0;
    for (const ch of seg) {
      if (/^[A-Za-z]$/.test(ch)) latin++;
      else if (/^[\u0400-\u04FF]$/.test(ch)) cyrillic++;
      else other++;
    }
    // cl100k/o200k merge common short words whole: <=4 latin chars ~1
    // token, then roughly +1 per extra 4 chars. Cyrillic coverage is
    // worse under BPE, so it saturates sooner (+1 per extra 2 chars).
    if (latin > 0) total += latin <= 4 ? 1 : 1 + Math.floor((latin - 4) / 4);
    if (cyrillic > 0) total += cyrillic <= 3 ? 1 : 1 + Math.floor((cyrillic - 3) / 2);
    if (other > 0) total += Math.ceil(other / 2);
  }
  return total;
}

function tokensForSymbolRun(run: string): number {
  let emoji = 0;
  let punct = 0;
  for (const ch of run) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isEmojiModifier(cp)) continue;
    if (isEmojiBase(cp)) emoji++;
    else punct++;
  }
  // Consecutive emoji fuse into ~3 tokens each under BPE; punctuation
  // packs roughly 1.3 chars per token.
  return emoji * 3 + Math.ceil(punct * 0.75);
}

/**
 * Estimate the real BPE token count of `text` (cl100k / o200k flavour).
 * Returns 0 for empty/whitespace-only input, minimum 1 for anything else.
 */
export function countRealTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  let raw = 0;
  for (const match of trimmed.matchAll(ALNUM_RUN)) {
    const seg = match[0];
    if (/^\s+$/.test(seg)) continue;
    if (/^[\p{L}\p{N}]/u.test(seg)) raw += tokensForLetterRun(seg);
    else raw += tokensForSymbolRun(seg);
  }

  const total = Math.max(1, Math.round(raw));
  return total;
}

/**
 * Live words-per-minute from real token throughput.
 * Returns 0 when no time has elapsed.
 */
export function estimateWordsPerMinute(realTokens: number, elapsedSec: number): number {
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return 0;
  return Math.round((realTokens * 60) / elapsedSec * 10) / 10;
}

/** Tokens per minute — the TRUE 4M HUD companion metric. */
export function estimateTokensPerMinute(realTokens: number, elapsedSec: number): number {
  if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return 0;
  return Math.round((realTokens * 60) / elapsedSec);
}
