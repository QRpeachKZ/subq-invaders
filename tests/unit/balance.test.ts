import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MILESTONE_OPUS,
  MILESTONE_SOL,
  MILESTONE_SUBQ,
  TARGET_TOKENS
} from '../../src/game/constants';
import {
  computeHarnessWaveTokenGain,
  computeInvaderTokenGain,
  computeMultiKillDuplication,
  computeWaveDescentStep,
  computeWaveFormation,
  computeWaveSpeed,
  computeWordTokenGain,
  getAcceleratedAttackTimer,
  getBossPacingState,
  getNextAutoUpgradeType,
  isGibberish
} from '../../src/game/balance';
import { loadSnapEnabled, saveSnapEnabled } from '../../src/game/storage';
import type { UpgradeState } from '../../src/game/types';

describe('milestone constants', () => {
  it('boss milestones are 512K / 1M / 1.9M with a 4M target', () => {
    expect(MILESTONE_SOL).toBe(512_000);
    expect(MILESTONE_OPUS).toBe(1_000_000);
    expect(MILESTONE_SUBQ).toBe(1_900_000);
    expect(TARGET_TOKENS).toBe(4_000_000);
    expect(MILESTONE_SUBQ).toBeLessThan(TARGET_TOKENS);
  });
});

describe('computeWaveSpeed', () => {
  it('scales with viewport width (desktop danger)', () => {
    const desktop = computeWaveSpeed(20, 'lite', 1, 1280, 1);
    const narrow = computeWaveSpeed(20, 'lite', 1, 520, 1);
    expect(desktop).toBeGreaterThan(narrow);
    // widthBoost = 1280/520 vs floor of 1 at 520px
    expect(desktop / narrow).toBeCloseTo(1280 / 520, 1);
  });

  it('accelerates as enemies thin out (aliveRatio scarcity)', () => {
    const full = computeWaveSpeed(20, 'lite', 1, 1280, 1);
    const sparse = computeWaveSpeed(20, 'lite', 1, 1280, 0.3);
    const nearlyGone = computeWaveSpeed(20, 'lite', 1, 1280, 0.05);
    expect(sparse).toBeGreaterThan(full);
    expect(nearlyGone).toBeGreaterThan(sparse);
    // scarcity boost caps at +78%
    const ratio = nearlyGone / full;
    expect(ratio).toBeLessThanOrEqual(1.79);
    expect(ratio).toBeGreaterThan(1.7);
  });

  it('is backward compatible with the old 3-arg call', () => {
    const legacy = computeWaveSpeed(10, 'true4m', 1);
    const explicit = computeWaveSpeed(10, 'true4m', 1, 800, 1);
    expect(legacy).toBeCloseTo(explicit, 10);
    expect(legacy).toBeGreaterThan(0);
  });

  it('stays under the arcade caps at extreme waves', () => {
    for (const mode of ['lite', 'true4m'] as const) {
      const v = computeWaveSpeed(100_000, mode, 1, 1280, 0.05);
      expect(v).toBeLessThanOrEqual(mode === 'lite' ? 290 : 245);
      expect(v).toBeGreaterThan(0);
    }
  });

  it('true4m is slower than lite at the same wave/viewport', () => {
    const t = computeWaveSpeed(30, 'true4m', 1, 1280, 1);
    const l = computeWaveSpeed(30, 'lite', 1, 1280, 1);
    expect(t).toBeLessThan(l);
  });
});

describe('computeWaveDescentStep', () => {
  it('desktop danger: LITE 5.6% / TRUE4M 4.2% of height with higher floors', () => {
    const h = 800;
    expect(computeWaveDescentStep(h, 'true4m')).toBeCloseTo(h * 0.042, 5);
    expect(computeWaveDescentStep(h, 'lite')).toBeCloseTo(h * 0.056, 5);
    expect(computeWaveDescentStep(h, 'true4m')).toBeLessThan(computeWaveDescentStep(h, 'lite'));
  });

  it('respects new minimums on tiny heights', () => {
    expect(computeWaveDescentStep(100, 'lite')).toBe(14);
    expect(computeWaveDescentStep(100, 'true4m')).toBe(11);
  });
});

describe('computeWaveFormation', () => {
  it('starts at 7x3 desktop / 5x3 mobile', () => {
    const d = computeWaveFormation(1, 0, 1280, 'lite');
    expect(d.cols).toBe(7);
    expect(d.rows).toBe(3);
    expect(d.maxEnemies).toBe(21);
    expect(d.wordEnemyCount).toBe(3);

    const m = computeWaveFormation(1, 0, 390, 'lite');
    expect(m.cols).toBe(5);
    expect(m.rows).toBe(3);
    expect(m.maxEnemies).toBe(15);
    expect(m.wordEnemyCount).toBe(2);
  });

  it('grows smoothly with tokens and wave progress', () => {
    const early = computeWaveFormation(2, 100_000, 1280, 'lite');
    const mid = computeWaveFormation(18, 2_000_000, 1280, 'lite');
    const late = computeWaveFormation(36, 4_000_000, 1280, 'lite');
    expect(mid.maxEnemies).toBeGreaterThan(early.maxEnemies);
    expect(late.maxEnemies).toBeGreaterThanOrEqual(mid.maxEnemies);
    expect(late.wordEnemyCount).toBeGreaterThan(early.wordEnemyCount);
  });

  it('caps at 48 desktop / 28 mobile enemies', () => {
    const d = computeWaveFormation(500, TARGET_TOKENS, 1280, 'true4m');
    const m = computeWaveFormation(500, TARGET_TOKENS, 390, 'true4m');
    expect(d.maxEnemies).toBeLessThanOrEqual(48);
    expect(m.maxEnemies).toBeLessThanOrEqual(28);
    expect(d.cols).toBeLessThanOrEqual(11);
    expect(m.cols).toBeLessThanOrEqual(7);
  });

  it('never produces zero enemies or more word enemies than enemies', () => {
    for (const vw of [320, 760, 1280, 1920]) {
      const f = computeWaveFormation(1, 0, vw, 'lite');
      expect(f.maxEnemies).toBeGreaterThan(0);
      expect(f.wordEnemyCount).toBeLessThanOrEqual(f.maxEnemies);
      expect(f.wordEnemyCount).toBeGreaterThanOrEqual(1);
    }
  });
});

describe('computeMultiKillDuplication', () => {
  it('duplicates the word K times and multiplies real tokens by K', () => {
    const r = computeMultiKillDuplication('VORTEX', 4);
    expect(r.duplicatedWords).toHaveLength(4);
    expect(r.duplicatedWords.every((w) => w === 'VORTEX')).toBe(true);
    expect(r.multiplier).toBe(4);
    expect(r.addedRealTokens).toBeGreaterThan(0);
  });

  it('clamps kill counts into the safe 1..60 range', () => {
    expect(computeMultiKillDuplication('ICE', 0).duplicatedWords).toHaveLength(1);
    expect(computeMultiKillDuplication('ICE', -5).duplicatedWords).toHaveLength(1);
    expect(computeMultiKillDuplication('ICE', 500).duplicatedWords).toHaveLength(60);
    expect(computeMultiKillDuplication('ICE', 2.9).multiplier).toBe(2);
  });
});

describe('computeInvaderTokenGain', () => {
  it('returns 0 in true4m — no virtual tokens ever', () => {
    expect(computeInvaderTokenGain(true, 5, 1000, 2, 'true4m')).toBe(0);
    expect(computeInvaderTokenGain(false, 0, 1, 1, 'true4m')).toBe(0);
  });

  it('lite is retuned to ~0.62x of the old fast-speedrun rate', () => {
    // Old values: word 1650, regular 540 at rail 0 / rank 1 / bonus 1.
    expect(computeInvaderTokenGain(true, 0, 1, 1, 'lite')).toBe(Math.round(1650 * 0.62));
    expect(computeInvaderTokenGain(false, 0, 1, 1, 'lite')).toBe(Math.round(540 * 0.62));
    const ratio =
      computeInvaderTokenGain(false, 0, 1, 1, 'lite') /
      computeInvaderTokenGain(true, 0, 1, 1, 'lite');
    expect(ratio).toBeCloseTo(540 / 1650, 2);
  });

  it('still scales with rail level, rank multiplier and bonus', () => {
    const base = computeInvaderTokenGain(false, 0, 1, 1, 'lite');
    expect(computeInvaderTokenGain(false, 2, 1, 1, 'lite')).toBeGreaterThan(base);
    expect(computeInvaderTokenGain(false, 0, 10, 1, 'lite')).toBeGreaterThan(base * 5);
    expect(computeInvaderTokenGain(false, 0, 1, 2, 'lite')).toBeGreaterThan(base);
  });
});

describe('computeWordTokenGain', () => {
  it('true4m returns real BPE token count', () => {
    expect(computeWordTokenGain('hello', 'true4m')).toBe(1);
    expect(computeWordTokenGain('contextmaxxing', 'true4m')).toBe(3);
    expect(computeWordTokenGain('Привет мир', 'true4m')).toBeGreaterThan(2);
  });

  it('lite returns 0 virtual extra (payout happens on kill/hit)', () => {
    expect(computeWordTokenGain('hello', 'lite')).toBe(0);
    expect(computeWordTokenGain('anything at all', 'lite')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Pacing simulations
// ---------------------------------------------------------------------------

/** Simulate the TRUE 4M SubQ Harness wave exchange. */
function simulateTrue4M(opts: { waveSeconds: number; dupPerWave: number; maxWaves?: number }) {
  const { waveSeconds, dupPerWave, maxWaves = 60 } = opts;
  let tokens = 0;
  let wave = 0;
  const marks: Record<number, number> = {};
  const milestones = [512_000, 1_000_000, 1_900_000, 4_000_000];
  while (tokens < TARGET_TOKENS && wave < maxWaves) {
    wave++;
    const gain = computeHarnessWaveTokenGain({
      wave,
      playerWaveTokens: 85, // ~25-30 typed words of real BPE tokens
      duplicatedBonusTokens: dupPerWave,
      enemiesKilled: 18 + Math.floor(wave / 4),
      currentTokens: tokens
    });
    tokens += gain.totalWaveContextTokens;
    for (const m of milestones) {
      if (marks[m] === undefined && tokens >= m) marks[m] = wave;
    }
  }
  const elapsedSec = wave * waveSeconds + 3 * 100; // ~100s per boss fight x3
  return { tokens, wave, marks, elapsedSec };
}

describe('computeHarnessWaveTokenGain', () => {
  it('splits the wave exchange into player + harness parts', () => {
    const g = computeHarnessWaveTokenGain({
      wave: 10,
      playerWaveTokens: 80,
      duplicatedBonusTokens: 30,
      enemiesKilled: 20,
      currentTokens: 500_000
    });
    expect(g.playerPart).toBe(110);
    expect(g.harnessPart).toBeGreaterThan(0);
    expect(g.totalWaveContextTokens).toBe(g.playerPart + g.harnessPart);
  });

  it('grows with wave number, kills and accumulated context', () => {
    const early = computeHarnessWaveTokenGain({
      wave: 2, playerWaveTokens: 50, duplicatedBonusTokens: 0, enemiesKilled: 10, currentTokens: 0
    });
    const late = computeHarnessWaveTokenGain({
      wave: 30, playerWaveTokens: 50, duplicatedBonusTokens: 0, enemiesKilled: 30, currentTokens: 3_000_000
    });
    expect(late.totalWaveContextTokens).toBeGreaterThan(early.totalWaveContextTokens * 3);
  });

  it('duplicated special-word tokens meaningfully boost wave throughput', () => {
    const plain = computeHarnessWaveTokenGain({
      wave: 15, playerWaveTokens: 85, duplicatedBonusTokens: 0, enemiesKilled: 20, currentTokens: 1_000_000
    });
    const skilled = computeHarnessWaveTokenGain({
      wave: 15, playerWaveTokens: 85, duplicatedBonusTokens: 60, enemiesKilled: 20, currentTokens: 1_000_000
    });
    expect(skilled.totalWaveContextTokens).toBeGreaterThan(plain.totalWaveContextTokens * 1.5);
  });
});

describe('TRUE 4M pacing (~15-20 min with SubQ Harness)', () => {
  it('casual player hits all milestones in order across ~28-36 waves', () => {
    const sim = simulateTrue4M({ waveSeconds: 26, dupPerWave: 0 });
    expect(sim.marks[512_000]).toBeGreaterThanOrEqual(5);
    expect(sim.marks[512_000]).toBeLessThanOrEqual(9);
    expect(sim.marks[1_000_000]).toBeGreaterThan(sim.marks[512_000]!);
    expect(sim.marks[1_000_000]).toBeLessThanOrEqual(14);
    expect(sim.marks[1_900_000]).toBeGreaterThan(sim.marks[1_000_000]!);
    expect(sim.marks[1_900_000]).toBeLessThanOrEqual(22);
    expect(sim.wave).toBeGreaterThanOrEqual(26);
    expect(sim.wave).toBeLessThanOrEqual(38);
    expect(sim.elapsedSec).toBeGreaterThanOrEqual(15 * 60);
    expect(sim.elapsedSec).toBeLessThanOrEqual(20 * 60 + 60);
  });

  it('special-word multi-kill duplication makes skilled play 25-65% faster', () => {
    const casual = simulateTrue4M({ waveSeconds: 26, dupPerWave: 0 });
    const skilled = simulateTrue4M({ waveSeconds: 26, dupPerWave: 55 });
    const reduction = (casual.wave - skilled.wave) / casual.wave;
    expect(reduction).toBeGreaterThanOrEqual(0.25);
    expect(reduction).toBeLessThanOrEqual(0.65);
    expect(skilled.marks[4_000_000]).toBeLessThan(casual.marks[4_000_000]!);
  });
});

/** Simulate the LITE wave phase (~5 min total run incl. ~2m of bosses). */
function simulateLite() {
  let tokens = 0;
  let wave = 0;
  const waveSeconds = 8.5;
  const bossTimeSec = 2 * 60; // ~2m of boss fights across the run
  while (tokens < TARGET_TOKENS && wave < 120) {
    wave++;
    const f = computeWaveFormation(wave, tokens, 1280, 'lite');
    const kills = Math.floor(f.maxEnemies * 0.55);
    const wordKills = Math.min(f.wordEnemyCount, Math.floor(kills * 0.3));
    const regKills = kills - wordKills;
    const rail = Math.min(3, Math.floor(wave / 8));
    const rankMult = Math.min(20, 5 + wave); // B..S rank band
    const wordGain = computeInvaderTokenGain(true, rail, rankMult, 1, 'lite');
    const regGain = computeInvaderTokenGain(false, rail, rankMult, 1, 'lite');
    tokens += wordKills * wordGain + regKills * regGain;
  }
  const waveTimeSec = wave * waveSeconds;
  return { tokens, wave, waveTimeSec, totalSec: waveTimeSec + bossTimeSec };
}

describe('LITE pacing (~5 minutes)', () => {
  it('an average B..S player reaches 4M in ~4-6 minutes total', () => {
    const sim = simulateLite();
    expect(sim.wave).toBeGreaterThanOrEqual(15);
    expect(sim.wave).toBeLessThanOrEqual(30);
    expect(sim.waveTimeSec).toBeGreaterThanOrEqual(150);
    expect(sim.waveTimeSec).toBeLessThanOrEqual(240);
    expect(sim.totalSec).toBeGreaterThanOrEqual(4 * 60);
    expect(sim.totalSec).toBeLessThanOrEqual(6 * 60);
  });
});

describe('storage snap toggle', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubLocalStorage() {
    const map = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
        setItem: (k: string, v: string) => void map.set(k, String(v)),
        removeItem: (k: string) => void map.delete(k)
      }
    });
  }

  it('loadSnapEnabled defaults to false', () => {
    // No window at all (node env) -> safe default false.
    expect(loadSnapEnabled()).toBe(false);
    stubLocalStorage();
    expect(loadSnapEnabled()).toBe(false);
  });

  it('saveSnapEnabled persists the toggle', () => {
    stubLocalStorage();
    saveSnapEnabled(true);
    expect(loadSnapEnabled()).toBe(true);
    saveSnapEnabled(false);
    expect(loadSnapEnabled()).toBe(false);
  });
});

describe('getBossPacingState', () => {
  it('early fight: 1.0x, 3 attacks', () => {
    const s = getBossPacingState(0);
    expect(s.damageMultiplier).toBe(1);
    expect(s.attacksPerCycle).toBe(3);
    expect(s.forceExhausted).toBe(false);
    expect(s.forceMeltdown).toBe(false);
  });

  it('60s: OVERDRIVE x1.5', () => {
    const s = getBossPacingState(60);
    expect(s.damageMultiplier).toBe(1.5);
    expect(s.attacksPerCycle).toBe(3);
    expect(s.phaseLabel).toBe('OVERDRIVE x1.5');
  });

  it('90s: OVERLOAD x2.5 with 2 attacks', () => {
    const s = getBossPacingState(90);
    expect(s.damageMultiplier).toBe(2.5);
    expect(s.attacksPerCycle).toBe(2);
    expect(s.phaseLabel).toBe('OVERLOAD x2.5');
  });

  it('112s: CORE MELTDOWN x4, forced exhausted', () => {
    const s = getBossPacingState(112);
    expect(s.damageMultiplier).toBe(4);
    expect(s.forceExhausted).toBe(true);
    expect(s.forceMeltdown).toBe(false);
    expect(s.phaseLabel).toBe('CORE MELTDOWN x4');
  });

  it('>=120s: guaranteed meltdown so boss never exceeds 120s', () => {
    const s = getBossPacingState(120);
    expect(s.forceMeltdown).toBe(true);
    expect(s.forceExhausted).toBe(true);
    expect(s.damageMultiplier).toBe(4);
    const s999 = getBossPacingState(999);
    expect(s999.forceMeltdown).toBe(true);
  });

  it('boundaries are inclusive at thresholds', () => {
    expect(getBossPacingState(59.99).damageMultiplier).toBe(1);
    expect(getBossPacingState(89.99).damageMultiplier).toBe(1.5);
    expect(getBossPacingState(111.99).damageMultiplier).toBe(2.5);
    expect(getBossPacingState(119.99).forceMeltdown).toBe(false);
  });
});

describe('getAcceleratedAttackTimer', () => {
  it('runs 2.6x faster while armed above the 0.65s floor', () => {
    expect(getAcceleratedAttackTimer(2.0, true, 0.1)).toBeCloseTo(1.74, 5);
  });

  it('normal speed when unarmed or below floor', () => {
    expect(getAcceleratedAttackTimer(2.0, false, 0.1)).toBeCloseTo(1.9, 5);
    // below 0.65 floor -> normal countdown even if armed
    expect(getAcceleratedAttackTimer(0.5, true, 0.1)).toBeCloseTo(0.4, 5);
  });

  it('never goes below 0', () => {
    expect(getAcceleratedAttackTimer(0.1, true, 1.0)).toBe(0);
  });
});

describe('getNextAutoUpgradeType', () => {
  const base: UpgradeState = {
    hp: 3,
    maxHp: 3,
    drones: 0,
    maxDrones: 3,
    railLevel: 0,
    maxRailLevel: 5,
    energyShield: false,
    shieldCharges: 0,
    overdriveCount: 0,
    maxOverdrives: 3
  };

  it('priority: repair > drone > railgun > shield > overdrive', () => {
    expect(getNextAutoUpgradeType({ ...base, hp: 1 }, 'lite')).toBe('repair');
    expect(getNextAutoUpgradeType(base, 'lite')).toBe('drone');
    expect(getNextAutoUpgradeType({ ...base, drones: 3 }, 'lite')).toBe('railgun');
    expect(getNextAutoUpgradeType({ ...base, drones: 3, railLevel: 5 }, 'lite')).toBe('shield');
    expect(
      getNextAutoUpgradeType({ ...base, drones: 3, railLevel: 5, energyShield: true, shieldCharges: 1 }, 'lite')
    ).toBe('overdrive');
  });

  it('returns null when everything is maxed', () => {
    const maxed: UpgradeState = {
      ...base,
      drones: 3,
      railLevel: 5,
      energyShield: true,
      shieldCharges: 1,
      overdriveCount: 3
    };
    expect(getNextAutoUpgradeType(maxed, 'lite')).toBeNull();
    expect(getNextAutoUpgradeType(maxed, 'true4m')).toBeNull();
  });
});

describe('isGibberish', () => {
  it('never flags normal English or Russian words', () => {
    for (const w of ['the', 'and', 'quick', 'brown', 'fox', 'hello', 'world', 'привет', 'машина', 'контекст']) {
      expect(isGibberish(w, [])).toBe(false);
    }
  });

  it('does not flag a single repeated word or fast typist output', () => {
    expect(isGibberish('the', ['the'])).toBe(false);
    expect(isGibberish('spam', ['spam'])).toBe(false);
    // fast typist: many distinct real words in a row
    const hist = ['the', 'quick', 'brown', 'fox', 'jumps', 'over'].map((w) => w);
    expect(isGibberish('lazy', hist)).toBe(false);
  });

  it('flags 3+ identical words in a row', () => {
    expect(isGibberish('spam', ['spam', 'spam'])).toBe(true);
    expect(isGibberish('бум', ['бум', 'бум'])).toBe(true);
    expect(isGibberish('test', ['TEST', 'Test'])).toBe(true); // case-insensitive
  });

  it('flags extreme same-character runs', () => {
    expect(isGibberish('aaaaaaa', [])).toBe(true);
    expect(isGibberish('77777777', [])).toBe(true);
  });

  it('flags vowel-less keyboard mash', () => {
    expect(isGibberish('qwrtpsdf', [])).toBe(true);
    expect(isGibberish('bcdfghjklmnp', [])).toBe(true);
  });
});
