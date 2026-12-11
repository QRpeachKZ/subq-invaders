import { TARGET_TOKENS } from './constants';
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
 * Formation horizontal speed in px/sec.
 * Desktop Danger: speed scales with arena width (`viewportWidth / 520`,
 * floor 1) so a 1280px desktop arena is genuinely fast and tense while
 * narrow arenas stay playable. Space Invaders scarcity: as enemies thin
 * out (`aliveRatio` drops), the survivors accelerate up to +78%.
 * LITE: `(36 + 34*(1-exp(-w/8)))`, TRUE 4M: `(30 + 32*(1-exp(-w/10)))`,
 * both capped at `290|245 * max(0.7, scale)`.
 * Backward compatible: `viewportWidth` defaults to 800, `aliveRatio` to 1.
 */
export function computeWaveSpeed(
  wave: number,
  mode: GameMode,
  scale: number,
  viewportWidth = 800,
  aliveRatio = 1
): number {
  const w = Math.max(1, Math.floor(wave));
  const widthBoost = Math.max(1, viewportWidth / 520);
  const scarcityBoost = 1 + (1 - Math.max(0.05, Math.min(1, aliveRatio))) * 0.78;
  const s = Math.max(0.7, scale);
  if (mode === 'true4m') {
    const base = (30 + 32 * (1 - Math.exp(-w / 10))) * widthBoost * scarcityBoost;
    return Math.min(base, 245 * s);
  }
  const base = (36 + 34 * (1 - Math.exp(-w / 8))) * widthBoost * scarcityBoost;
  return Math.min(base, 290 * s);
}

/** Vertical descent step applied each time the formation hits an edge. */
export function computeWaveDescentStep(height: number, mode: GameMode): number {
  if (mode === 'true4m') return Math.max(11, height * 0.042);
  return Math.max(14, height * 0.056);
}

/**
 * Dynamic enemy count scaling. Progress blends token progress
 * (`tokens / TARGET_TOKENS`) with wave progress (`wave / 36`) so the
 * formation grows smoothly whether the player is fast or slow.
 * Desktop (>=760px): 7x3 (21) -> 11 cols x up to 5 rows, hard cap 48,
 * word enemies 3 -> 7. Mobile/tablet: 5x3 (15) -> 7x4, cap 28,
 * word enemies 2 -> 5.
 */
export function computeWaveFormation(
  wave: number,
  tokens: number,
  viewportWidth: number,
  mode: GameMode
): { cols: number; rows: number; wordEnemyCount: number; maxEnemies: number } {
  void mode; // formation budget is viewport-driven; mode only affects pacing elsewhere
  const tokenProgress = Math.max(0, Math.min(1, tokens / TARGET_TOKENS));
  const waveProgress = Math.max(0, Math.min(1, Math.max(1, wave) / 36));
  const p = Math.max(tokenProgress, waveProgress);
  const desktop = viewportWidth >= 760;

  let cols: number;
  let rows: number;
  let wordEnemyCount: number;
  let cap: number;
  if (desktop) {
    cols = 7 + Math.round(4 * p);
    rows = 3 + Math.round(2 * p);
    wordEnemyCount = 3 + Math.round(4 * p);
    cap = 48;
  } else {
    cols = 5 + Math.round(2 * p);
    rows = 3 + Math.round(p);
    wordEnemyCount = 2 + Math.round(3 * p);
    cap = 28;
  }
  while (cols * rows > cap && rows > 1) rows--;
  if (cols * rows > cap) cols = Math.max(1, Math.floor(cap / rows));
  const maxEnemies = cols * rows;
  wordEnemyCount = Math.min(wordEnemyCount, maxEnemies);
  return { cols, rows, wordEnemyCount, maxEnemies };
}

/**
 * Special-word multi-kill duplication. When a special word kills K>=1
 * enemies, returns K copies of the word (clamped 1..60 for array safety)
 * and the multiplied real-token count (`countRealTokens(word) * K`).
 */
export function computeMultiKillDuplication(
  word: string,
  killCount: number
): { duplicatedWords: string[]; addedRealTokens: number; multiplier: number } {
  const k = Math.max(1, Math.min(60, Math.floor(killCount) || 1));
  return {
    duplicatedWords: new Array<string>(k).fill(word),
    addedRealTokens: countRealTokens(word) * k,
    multiplier: k
  };
}

/**
 * Virtual token reward for killing an invader.
 * HARD RULE: TRUE 4M never awards virtual tokens — returns 0.
 * LITE awards the prototype formula, retuned ~0.62x for the ~5 minute
 *   pace:   base = isWordEnemy ? 1650 : 540, scaled by (1 + railLevel*0.45),
 *   multiplied by DMC rank multiplier, situational bonus and PACE_FACTOR.
 */
export const LITE_PACE_FACTOR = 0.62;

export function computeInvaderTokenGain(
  isWordEnemy: boolean,
  railLevel: number,
  rankMult: number,
  bonusMult: number,
  mode: GameMode
): number {
  if (mode === 'true4m') return 0;
  const base = (isWordEnemy ? 1650 : 540) * (1 + railLevel * 0.45) * LITE_PACE_FACTOR;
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

// ---------------------------------------------------------------------------
// SubQ Harness wave token exchange (TRUE 4M pacing)
// ---------------------------------------------------------------------------
//
// Each completed wave sends the player's accumulated wave text — including
// every K-duplicated special word — plus a growing arena context window to
// the SubQ Savant, and receives the opponent's next wave directive. The
// harness "re-reads" ~1% of the accumulated context every turn, so late
// waves naturally cost more context tokens: a real multi-turn transcript.
//
// Calibrated so an active player clearing ~1 wave per 26-30s reaches:
//   512K @ wave ~7  (~3-4 min), 1.0M @ wave ~12 (~7 min),
//   1.9M @ wave ~19 (~11-12.5 min), 4.0M @ wave ~30 (~16-19 min incl. bosses).

const HARNESS_ARENA_BASE = 52_000;
const HARNESS_ARENA_WAVE_SLOPE = 4_400;
const HARNESS_KILL_BONUS = 90;
const HARNESS_DUP_FACTOR = 2_200;
const HARNESS_CONTEXT_REPLAY = 0.01;

export interface HarnessWaveGainParams {
  wave: number;
  playerWaveTokens: number;
  duplicatedBonusTokens: number;
  enemiesKilled: number;
  currentTokens: number;
}

export interface HarnessWaveGain {
  /** Total tokens this wave's context exchange contributes to the run. */
  totalWaveContextTokens: number;
  /** This wave's typed text: raw player tokens + duplicated special-word tokens. */
  playerPart: number;
  /** Arena context window + accumulated-context replay + duplicated-word boost. */
  harnessPart: number;
}

export function computeHarnessWaveTokenGain(p: HarnessWaveGainParams): HarnessWaveGain {
  const wave = Math.max(1, Math.floor(p.wave) || 1);
  const playerWaveTokens = Math.max(0, Math.floor(p.playerWaveTokens) || 0);
  const duplicatedBonusTokens = Math.max(0, Math.floor(p.duplicatedBonusTokens) || 0);
  const enemiesKilled = Math.max(0, Math.floor(p.enemiesKilled) || 0);
  const currentTokens = Math.max(0, Math.floor(p.currentTokens) || 0);

  const playerPart = playerWaveTokens + duplicatedBonusTokens;
  const arenaContext =
    HARNESS_ARENA_BASE +
    wave * HARNESS_ARENA_WAVE_SLOPE +
    enemiesKilled * HARNESS_KILL_BONUS;
  const harnessPart =
    arenaContext +
    duplicatedBonusTokens * HARNESS_DUP_FACTOR +
    Math.round(currentTokens * HARNESS_CONTEXT_REPLAY);

  return {
    totalWaveContextTokens: playerPart + harnessPart,
    playerPart,
    harnessPart
  };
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
