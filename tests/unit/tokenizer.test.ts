import { describe, expect, it } from 'vitest';
import { countRealTokens, estimateTokensPerMinute, estimateWordsPerMinute } from '../../src/game/tokenizer';

describe('countRealTokens', () => {
  it('returns 0 for empty / whitespace input', () => {
    expect(countRealTokens('')).toBe(0);
    expect(countRealTokens('   \n\t  ')).toBe(0);
  });

  it('returns minimum 1 for any non-empty trimmed text', () => {
    expect(countRealTokens('x')).toBe(1);
    expect(countRealTokens('a')).toBe(1);
  });

  it('counts simple English words ~1 token each', () => {
    expect(countRealTokens('hello')).toBe(1);
    expect(countRealTokens('hello world')).toBe(2);
    expect(countRealTokens('the quick brown fox')).toBe(4);
  });

  it('scales long latin words like BPE subwords', () => {
    // 13 chars -> 1 + floor((13-4)/4) = 3
    expect(countRealTokens('contextmaxxing')).toBe(3);
    expect(countRealTokens('antidisestablishmentarianism')).toBeGreaterThan(4);
  });

  it('prices digit runs ~3 digits per token', () => {
    expect(countRealTokens('123')).toBe(1);
    expect(countRealTokens('4000000')).toBe(3); // ceil(7/3)
    // 3 + tokens(6 letters -> 1) = 4
    expect(countRealTokens('4000000 tokens')).toBe(4);
  });

  it('prices cyrillic words higher than latin (worse BPE coverage)', () => {
    const ru = countRealTokens('привет');
    const en = countRealTokens('privet');
    expect(ru).toBeGreaterThan(en);
    expect(countRealTokens('машинноеобучение')).toBeGreaterThan(3);
  });

  it('counts punctuation as tokens', () => {
    expect(countRealTokens('hello, world!')).toBe(4);
    expect(countRealTokens('end.')).toBe(2);
  });

  it('counts emoji heavily (~3 tokens each)', () => {
    expect(countRealTokens('🔥')).toBe(3);
    expect(countRealTokens('go 🚀 now')).toBeGreaterThanOrEqual(5);
  });

  it('handles mixed alphanumeric runs', () => {
    expect(countRealTokens('abc123')).toBe(2); // abc=1, 123=1
    expect(countRealTokens('wave512k')).toBeGreaterThanOrEqual(2);
  });

  it('is deterministic', () => {
    const s = 'The quick brown fox jumps over 13 lazy dogs! 🔥';
    expect(countRealTokens(s)).toBe(countRealTokens(s));
    expect(countRealTokens(s)).toBeGreaterThan(8);
  });
});

describe('estimateWordsPerMinute', () => {
  it('computes tokens*60/elapsed', () => {
    expect(estimateWordsPerMinute(120, 60)).toBe(120);
    expect(estimateWordsPerMinute(60, 30)).toBe(120);
  });

  it('returns 0 for zero/negative/NaN elapsed', () => {
    expect(estimateWordsPerMinute(100, 0)).toBe(0);
    expect(estimateWordsPerMinute(100, -5)).toBe(0);
    expect(estimateWordsPerMinute(100, NaN)).toBe(0);
  });

  it('estimateTokensPerMinute rounds to integer', () => {
    expect(estimateTokensPerMinute(100, 60)).toBe(100);
    expect(estimateTokensPerMinute(50, 60)).toBe(50);
  });
});
