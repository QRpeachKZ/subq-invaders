import { countRealTokens } from './tokenizer';
import type { GameMode, UpgradeState } from './types';

export interface BossPacingState {
  damageMultiplier: number;
  attacksPerCycle: number;
  forceExhausted: boolean;
  forceMeltdown: boolean;
  phaseLabel: string;
}

export type AutoUpgradeType = 'repair' | 'drone' | 'railgun' | 'shield' | 'overdrive';

/**
 * Formation horizontal speed in px/sec (pre-scale).
 * TRUE 4M uses the spec asymptotic cap `16 + 18*(1 - exp(-wave/12))`
 * which converges to 34 — wave 500 or 5000 stays playable.
 * LITE gets an arcade boost on the same asymptote but a hard ceiling
 * so physics never breaks.
 */
export function computeWaveSpeed(wave: number, mode: GameMode, scale: number): number {
  const w = Math.max(1, Math.floor(wave));
  const asymptotic = 16 + 18 * (1 - Math.exp(-w / 12));
  if (mode === 'true4m') return asymptotic * scale;
  return Math.min(asymptotic * 1.4, 90) * scale;
}

/** Vertical descent step applied each time the formation hits an edge. */
export function computeWaveDescentStep(height: number, mode: GameMode): number {
  if (mode === 'true4m') return Math.max(8, height * 0.028);
  return Math.max(10, height * 0.042);
}

/**
 * Virtual token reward for killing an invader.
 * HARD RULE: TRUE 4M never awards virtual tokens — returns 0.
 * LITE awards the prototype formula:
 *   base = isWordEnemy ? 1650 : 540, scaled by (1 + railLevel*0.45),
 *   multiplied by DMC rank multiplier and situational bonus.
 */
export function computeInvaderTokenGain(
  isWordEnemy: boolean,
  railLevel: number,
  rankMult: number,
  bonusMult: number,
  mode: GameMode
): number {
  if (mode === 'true4m') return 0;
  const base = (isWordEnemy ? 1650 : 540) * (1 + railLevel * 0.45);
  return Math.round(base * rankMult * bonusMult);
}

/**
 * Token accounting for a typed word.
 * TRUE 4M: real BPE-estimated tokens of the actual text.
 * LITE: 0 virtual extra — LITE already pays out on kill/hit via
 * computeInvaderTokenGain; the real count is tracked separately
 * in state.realTokens for stats/WPM in both modes.
 */
export function computeWordTokenGain(rawWord: string, mode: GameMode): number {
  if (mode === 'true4m') return countRealTokens(rawWord);
  return 0;
}

/**
 * Strict <=120s boss pacing. Boss fights must NEVER exceed 120s:
 *  <60s   1.0x dmg, 3 attacks/cycle
 *  60-90s 1.5x dmg, 3 attacks/cycle, 'OVERDRIVE x1.5'
 *  90-112 2.5x dmg, 2 attacks/cycle, 'OVERLOAD x2.5'
 *  112-120 4.0x dmg, permanently exhausted, 'CORE MELTDOWN x4'
 *  >=120  meltdown guaranteed — caller collapses the boss core.
 */
export function getBossPacingState(elapsedSec: number): BossPacingState {
  const t = Math.max(0, elapsedSec);
  if (t >= 120) {
    return {
      damageMultiplier: 4.0,
      attacksPerCycle: 1,
      forceExhausted: true,
      forceMeltdown: true,
      phaseLabel: 'CORE MELTDOWN'
    };
  }
  if (t >= 112) {
    return {
      damageMultiplier: 4.0,
      attacksPerCycle: 2,
      forceExhausted: true,
      forceMeltdown: false,
      phaseLabel: 'CORE MELTDOWN x4'
    };
  }
  if (t >= 90) {
    return {
      damageMultiplier: 2.5,
      attacksPerCycle: 2,
      forceExhausted: false,
      forceMeltdown: false,
      phaseLabel: 'OVERLOAD x2.5'
    };
  }
  if (t >= 60) {
    return {
      damageMultiplier: 1.5,
      attacksPerCycle: 3,
      forceExhausted: false,
      forceMeltdown: false,
      phaseLabel: 'OVERDRIVE x1.5'
    };
  }
  return {
    damageMultiplier: 1.0,
    attacksPerCycle: 3,
    forceExhausted: false,
    forceMeltdown: false,
    phaseLabel: 'SOLAR FLARE'
  };
}

/**
 * Attack countdown step. When the player has armed a defense word and
 * the remaining timer is above the 0.65s floor, the countdown runs
 * 2.6x faster so defenses trigger snappily instead of dead-waiting.
 */
export function getAcceleratedAttackTimer(
  currentTimer: number,
  isArmed: boolean,
  dt: number
): number {
  const step = isArmed && currentTimer > 0.65 ? dt * 2.6 : dt;
  return Math.max(0, currentTimer - step);
}

/**
 * Pick the next automatic upgrade. Order:
 * Repair -> Drone -> Railgun -> Energy Shield -> Overdrive.
 * Returns null when everything is maxed (overdrive repeats up to
 * maxOverdrives times, then null).
 */
export function getNextAutoUpgradeType(
  s: UpgradeState,
  mode: GameMode
): AutoUpgradeType | null {
  void mode; // upgrade order is identical in both modes; overdrive payoff differs at apply-time
  if (s.hp < s.maxHp) return 'repair';
  if (s.drones < s.maxDrones) return 'drone';
  if (s.railLevel < s.maxRailLevel) return 'railgun';
  if (!s.energyShield || s.shieldCharges < 1) return 'shield';
  if (s.overdriveCount < s.maxOverdrives) return 'overdrive';
  return null;
}

/**
 * Gibberish / spam detection.
 * NEVER false-positives on normal English/Russian words or fast typists:
 * requires 3+ identical consecutive words, an extreme same-char run,
 * or a keyboard-mash pattern with no vowels/structure.
 */
export function isGibberish(word: string, recentHistory: string[]): boolean {
  const w = word.trim().toLowerCase();
  if (w.length === 0) return false;

  // 3+ identical words in a row (current word + last two history entries).
  const tail = recentHistory.slice(-2).map((h) => h.trim().toLowerCase());
  if (tail.length === 2 && tail[0] === w && tail[1] === w) return true;

  // Extreme repeated single character ("aaaaaaa", "77777777").
  if (/^(.)\1{5,}$/u.test(w)) return true;

  // Keyboard mash: 6+ chars, zero vowels, mostly unique keys. Real words
  // in EN/RU always contain a vowel, so this can't hit legitimate text.
  if (w.length >= 6 && !/[аеёиоуыэюяaeiouy]/i.test(w)) {
    const unique = new Set(w).size;
    if (unique > w.length * 0.6) return true;
  }

  return false;
}
