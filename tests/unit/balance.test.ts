import { describe, expect, it } from 'vitest';
import {
  computeInvaderTokenGain,
  computeWaveDescentStep,
  computeWaveSpeed,
  computeWordTokenGain,
  getAcceleratedAttackTimer,
  getBossPacingState,
  getNextAutoUpgradeType,
  isGibberish
} from '../../src/game/balance';
import type { UpgradeState } from '../../src/game/types';

describe('computeWaveSpeed', () => {
  it('true4m follows the asymptotic cap 16 + 18*(1-exp(-wave/12))', () => {
    const s1 = computeWaveSpeed(1, 'true4m', 1);
    const s100 = computeWaveSpeed(100, 'true4m', 1);
    const s5000 = computeWaveSpeed(5000, 'true4m', 1);
    const expected = 16 + 18 * (1 - Math.exp(-100 / 12));
    expect(s100).toBeCloseTo(expected, 5);
    expect(s5000).toBeLessThan(35); // asymptote is 34
    expect(s5000).toBeGreaterThan(s100 - 1);
    expect(s1).toBeLessThan(s100);
  });

  it('never breaks physics at extreme waves in either mode', () => {
    for (const mode of ['lite', 'true4m'] as const) {
      const v = computeWaveSpeed(100_000, mode, 1);
      expect(v).toBeLessThanOrEqual(mode === 'lite' ? 90 : 35);
      expect(v).toBeGreaterThan(0);
    }
  });

  it('applies scale multiplier', () => {
    expect(computeWaveSpeed(10, 'true4m', 2)).toBeCloseTo(computeWaveSpeed(10, 'true4m', 1) * 2, 5);
  });
});

describe('computeWaveDescentStep', () => {
  it('true4m is softer than lite', () => {
    const h = 800;
    expect(computeWaveDescentStep(h, 'true4m')).toBeCloseTo(h * 0.028, 5);
    expect(computeWaveDescentStep(h, 'lite')).toBeCloseTo(h * 0.042, 5);
    expect(computeWaveDescentStep(h, 'true4m')).toBeLessThan(computeWaveDescentStep(h, 'lite'));
  });

  it('respects minimums on tiny heights', () => {
    expect(computeWaveDescentStep(100, 'lite')).toBe(10);
    expect(computeWaveDescentStep(100, 'true4m')).toBe(8);
  });
});

describe('computeInvaderTokenGain', () => {
  it('returns 0 in true4m — no virtual tokens ever', () => {
    expect(computeInvaderTokenGain(true, 5, 1000, 2, 'true4m')).toBe(0);
    expect(computeInvaderTokenGain(false, 0, 1, 1, 'true4m')).toBe(0);
  });

  it('lite word-enemy base is 1650 scaled by rail/rank/bonus', () => {
    expect(computeInvaderTokenGain(true, 0, 1, 1, 'lite')).toBe(1650);
    expect(computeInvaderTokenGain(false, 0, 1, 1, 'lite')).toBe(540);
    // railLevel 2 -> (1 + 2*0.45) = 1.9
    expect(computeInvaderTokenGain(false, 2, 1, 1, 'lite')).toBe(1026);
    // rank x10, bonus x1.5 -> 540*1*10*1.5 = 8100
    expect(computeInvaderTokenGain(false, 0, 10, 1.5, 'lite')).toBe(8100);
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
