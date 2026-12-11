// GameEngine — full 60fps update + render loop for SUBQ // INVADERS.
// Ported from docs/prototype.html with the Stage-3 fixes:
//   * render() ALWAYS draws every alive invader via drawVoxelInvader()
//     and the active boss via drawActiveBoss() (prototype never called them).
//   * LITE vs TRUE 4M token accounting, anti-paste, checkpoints, <=120s
//     boss pacing, Snap judge queue, debug hooks.

import {
  BOSS_ATTACK_TIMER_SEC,
  BOSS_CONFIGS,
  BOSS_DEATH_ANIM_SEC,
  BOSS_EXHAUSTED_SEC,
  BOSS_INTRO_SEC,
  BOSS_TOUCH_ATTACK_TIMER_SEC,
  DEFENSE_GROUPS,
  EMOJI_KEYS,
  MILESTONE_OPUS,
  MILESTONE_SOL,
  MILESTONE_SUBQ,
  NICKNAME_MAX_LEN,
  PANIC_WORDS,
  RANKS,
  SECRET_BOSS_FX_WORDS,
  SUBQ_SHOT_COLORS,
  TARGET_TOKENS,
  WORD_BANK,
  BOSS_MAX_DURATION_SEC
} from './constants';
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
} from './balance';
import { countRealTokens, estimateTokensPerMinute, estimateWordsPerMinute } from './tokenizer';
import {
  clearCheckpoint,
  getNickname,
  loadCheckpoint,
  loadSnapEnabled,
  saveCheckpoint,
  saveSnapEnabled
} from './storage';
import type {
  ActiveBoss,
  BossId,
  DefenseAction,
  GameMode,
  GameState,
  HarnessDirective,
  Invader,
  InvaderType,
  KeyboardMode,
  Lang,
  ShipStage,
  Theme,
  WordEntry
} from './types';
import {
  drawActiveBoss,
  drawBoltWithGlow,
  drawCryoFieldOverlay,
  drawExplosionRing,
  drawFractalLightning,
  drawHyperBeam,
  drawMuzzleFlash,
  drawMultiKillTokenChip,
  drawSubQShip,
  drawVoxelBlock,
  drawVoxelInvader,
  drawVortexSwirl,
  drawWarpOutroHUD,
  formatTime,
  formatTokens,
  getPalette
} from '../render/voxels';
import { audioEngine } from '../audio/engine';
import { requestNextWaveFromHarness, SnapJudgeQueue } from '../subq/client';
import type { BlackBoxPayload, HarnessWaveRequest } from '../subq/client';

// ---------------------------------------------------------------------------
// Public config / events
// ---------------------------------------------------------------------------

export interface EngineConfig {
  canvas: HTMLCanvasElement;
  wordInput: HTMLInputElement;
  playfield: HTMLElement;
  appShell: HTMLElement;
  getApiKey(): string;
  getKeyboardMode(): KeyboardMode;
  /** True while a modal (settings/gameover/callsign/cert) owns the screen. */
  isModalOpen(): boolean;
  /** Type-to-start matched НАЧАТЬ/START — main.ts validates nickname & launches. */
  onLaunchRequest(lang: Lang): void;
  onGameOver(): void;
  onVictory(): void;
  /** SubQ Harness opponent directive for the next wave (banner UI). */
  onHarnessDirective?(directive: HarnessDirective): void;
  /** Boss OST track changes ('sol' | 'opus' | 'subq' | null -> 'waves'). */
  onBossTrack?(bossId: BossId | null): void;
}

interface BoltMeta {
  piercing: boolean;
  critLabel: string;
  target: Invader | 'boss' | null;
  /** Raw word the player typed that launched this bolt (multi-kill dupes). */
  combatWord?: string;
}

const OUTRO_MILESTONES = [
  { tokens: 128_000, label: '128K LEGACY', color: '#8E95A9' },
  { tokens: 256_000, label: '256K EXPANSION', color: '#00E5FF' },
  { tokens: 512_000, label: '512K SOL', color: '#FFB800' },
  { tokens: 1_000_000, label: '1M OPUS', color: '#FF6B1A' },
  { tokens: 2_000_000, label: '2M HYPER-STREAM', color: '#7C5CFF' },
  { tokens: 4_000_000, label: '4M SINGULARITY', color: '#FF2E93' }
];

const ERROR_413_POOL = [
  '413', '413', '413', '413',
  'ERR 413', 'HTTP 413',
  '413 TOO LARGE', 'TOO LARGE REQUEST', 'PAYLOAD TOO LARGE'
];
const ERROR_413_COLORS = ['#ff3355', '#ff3355', '#ff9900', '#ffffff'];

const TRUE4M_PASTE_TOAST = 'TRUE 4M: TYPE IT LIVE — PASTE DISABLED';
const CHECKPOINT_EVERY_WORDS = 5;
const SNAP_BOOST_MULT = 1.15;
const SNAP_BOOST_SEC = 6;
const SNAP_SPAM_PENALTY = 14;
const MAX_DRONES = 4;
const MAX_RAIL = 5;
const MAX_OVERDRIVES = 99;

function $(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

const BOSS_MILESTONES: { id: BossId; at: number }[] = [
  { id: 'sol', at: MILESTONE_SOL },
  { id: 'opus', at: MILESTONE_OPUS },
  { id: 'subq', at: MILESTONE_SUBQ }
];

// ---------------------------------------------------------------------------
// Engine
// ---------------------------------------------------------------------------

export class GameEngine {
  readonly state: GameState;

  private readonly cfg: EngineConfig;
  private readonly ctx: CanvasRenderingContext2D | null;

  // Runtime-only fields
  private formationDir = 1;
  private animFrame = 0;
  private animAccum = 0;
  private shake = 0;
  private invulnTimer = 0;
  private dashOffsetX = 0;
  private dashTimer = 0;
  private upgPool = 0;
  private nextUpgCost = 15;
  private upgStep = 0;
  private panicUses = 0;
  private lastWord = '';
  private wordStartTime = 0;
  private freezeDecayTimer = 0;
  private defeatedBosses = new Set<BossId>();
  private pendingRealTokens = 0; // TRUE 4M boss-fight buffer
  private isTouchDevice = false;
  private nextInvaderId = 1;
  private nextBoltId = 1;
  private boltMeta = new Map<number, BoltMeta>();

  // Loop
  private rafId: number | null = null;
  private lastTs = 0;
  private destroyed = false;
  private resizeObserver: ResizeObserver | null = null;

  // Snap judge
  private snapQueue: SnapJudgeQueue | null = null;
  private snapApiKey = '';
  private snapAvailable = false;
  private savantAvailable = false;
  private lastSnapSignature = '';

  // SubQ Harness opponent loop
  private harnessSpeedBonus = 1;
  private waveDuplicatedWords: string[] = [];
  private waveKills = 0;
  private harnessWavesCompleted = 0;
  private harnessSeq = 0;
  private lastCombatWord = '';

  // TRUE 4M anti-paste tracking
  private lastInputValue = '';
  private lastInputLen = 0;

  // Render stats (getCanvasStats)
  private lastRenderedInvaders = 0;
  private lastRenderedBoss = 0;

  // Cached HUD elements
  private ui: Record<string, HTMLElement | null> = {};
  private toastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: EngineConfig) {
    this.cfg = config;
    this.isTouchDevice =
      typeof window !== 'undefined' &&
      (window.matchMedia?.('(pointer: coarse)').matches ||
        'ontouchstart' in window ||
        window.innerWidth <= 760);

    this.state = this.createInitialState('lite');
    this.resetRuntimeFields();
    this.ctx = config.canvas.getContext?.('2d') ?? null;

    this.cacheUi();
    this.bindInput();
    this.bindResize();

    this.syncVisualViewport();
    this.resizeCanvas();

    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  // =========================================================================
  // State helpers
  // =========================================================================

  private get W(): number { return this.state.width ?? 800; }
  private get H(): number { return this.state.height ?? 480; }
  private get SC(): number { return this.state.scale ?? 1; }
  private get PX(): number { return this.state.playerX ?? this.W / 2; }
  private get PY(): number { return this.state.playerY ?? this.H - 40; }
  private get DY(): number { return this.state.dangerY ?? this.PY - 40; }
  private get TM(): number { return this.state.time ?? 0; }

  private createInitialState(gameMode: GameMode): GameState {
    return {
      runMode: 'prestart',
      gameMode,
      theme: 'obsidian',
      lang: 'en',
      keyboardMode: 'native',
      nickname: getNickname() || 'ANON',
      hasApiKey: false,
      subqLive: false,
      snapEnabled: loadSnapEnabled(),

      tokens: 0,
      realTokens: 0,
      comboPoints: 0,
      rankIdx: 0,
      peakRankIdx: 0,
      hp: 3,
      maxHp: 3,
      wave: 1,
      runTime: 0,
      speedScale: 1,

      invaders: [],
      boss: null,
      bolts: [],
      particles: [],
      fxRings: [],
      fxBeams: [],
      fxLightning: [],
      shardDrops: [],
      floatTexts: [],
      errorParticles: [],
      errorBanners: [],
      toasts: [],

      typedWords: [],
      typedWordsSample: [],
      wordCount: 0,
      combatLog: [],

      drones: 0,
      railLevel: 0,
      energyShield: false,
      shieldCharges: 0,
      overdriveCount: 0,
      shards: 0,

      snapRequests: 0,
      snapInputTokens: 0,
      snapOutputTokens: 0,
      snapNoul: null,
      snapQuality: null,
      snapBoostT: 0,
      snapSpamWarnT: 0,

      savantResult: null,
      checkpoint: null,

      outro: null,
      victoryT: 0,

      width: 800,
      height: 480,
      dpr: 1,
      scale: 1,
      time: 0,
      playerX: 400,
      playerY: 420,
      dangerY: 375,
      formationDir: 1,
      animFrame: 0,
      animAccum: 0,
      shake: 0,
      invulnTimer: 0,
      dashOffsetX: 0,
      dashTimer: 0,
      afterimages: [],
      blockShieldActive: false,
      blockShieldFlash: 0,
      counterFlashTimer: 0,
      decayTimer: 1,
      freezeDecayTimer: 0,
      cryoTimer: 0,
      upgPool: 0,
      nextUpgCost: 15,
      upgStep: 0,
      panicUses: 0,
      lastWord: '',
      wordStartTime: 0
    };
  }

  private resetRuntimeFields(): void {
    const s = this.state;
    this.formationDir = 1;
    this.animFrame = 0;
    this.animAccum = 0;
    this.shake = 0;
    this.invulnTimer = 0;
    this.dashOffsetX = 0;
    this.dashTimer = 0;
    this.upgPool = 0;
    this.nextUpgCost = 15;
    this.upgStep = 0;
    this.panicUses = 0;
    this.lastWord = '';
    this.wordStartTime = 0;
    this.freezeDecayTimer = 0;
    this.defeatedBosses.clear();
    this.pendingRealTokens = 0;
    this.harnessSpeedBonus = 1;
    this.waveDuplicatedWords = [];
    this.waveKills = 0;
    this.lastCombatWord = '';
    this.harnessSeq++; // invalidate any in-flight Harness wave request

    // CRITICAL: never clobber the live playfield dimensions with hardcoded
    // 800x480 defaults — resetGame()/launch() must keep the real viewport
    // size so spawnWave()/spawnBoss() coordinates match the canvas. The
    // 800x480 fallback only applies before the first resizeCanvas() (boot).
    const liveWidth = s.width && Number.isFinite(s.width) && s.width > 0 ? s.width : 800;
    const liveHeight = s.height && Number.isFinite(s.height) && s.height > 0 ? s.height : 480;
    s.width = liveWidth;
    s.height = liveHeight;
    s.dpr = s.dpr && Number.isFinite(s.dpr) && s.dpr > 0 ? s.dpr : 1;
    s.scale = s.scale && Number.isFinite(s.scale) && s.scale > 0 ? s.scale : 1;
    s.time = 0;
    s.playerX = s.width / 2;
    s.playerY = s.height - Math.max(22, s.height * 0.11);
    s.dangerY = s.playerY - Math.max(20, s.height * 0.09);
    s.formationDir = 1;
    s.animFrame = 0;
    s.animAccum = 0;
    s.shake = 0;
    s.invulnTimer = 0;
    s.dashOffsetX = 0;
    s.dashTimer = 0;
    s.afterimages = [];
    s.blockShieldActive = false;
    s.blockShieldFlash = 0;
    s.counterFlashTimer = 0;
    s.decayTimer = 1;
    s.freezeDecayTimer = 0;
    s.cryoTimer = 0;
    s.upgPool = 0;
    s.nextUpgCost = 15;
    s.upgStep = 0;
    s.panicUses = 0;
    s.lastWord = '';
    s.wordStartTime = 0;
    this.boltMeta.clear();
  }

  /** Full reset of run state (keeps mode/nickname/theme/lang). */
  resetGame(): void {
    const s = this.state;
    audioEngine.stopWarpOutroAudio();
    audioEngine.setOstDuck(false);

    s.runMode = 'prestart';
    s.outro = null;
    s.runTime = 0;
    s.tokens = 0;
    s.realTokens = 0;
    s.hp = 3;
    s.maxHp = 3;
    s.energyShield = false;
    s.shieldCharges = 0;
    s.overdriveCount = 0;
    s.shards = 0;
    s.comboPoints = 0;
    s.rankIdx = 0;
    s.peakRankIdx = 0;
    s.wave = 1;
    s.typedWords = [];
    s.typedWordsSample = [];
    s.wordCount = 0;
    s.combatLog = [];
    s.drones = 0;
    s.railLevel = 0;
    s.savantResult = null;
    s.victoryT = 0;
    s.boss = null;
    s.invaders = [];
    s.bolts = [];
    s.particles = [];
    s.fxRings = [];
    s.fxBeams = [];
    s.fxLightning = [];
    s.shardDrops = [];
    s.floatTexts = [];
    s.errorParticles = [];
    s.errorBanners = [];
    s.toasts = [];
    s.screenFlashes = [];
    s.muzzleFlashes = [];
    s.vortexSwirls = [];
    s.iceShards = [];
    s.multiKillTokens = [];
    s.waveWordBuffer = [];
    s.totalDuplicatedWords = 0;
    s.harnessPending = false;
    s.lastHarnessDirective = null;
    s.activeBossTrack = null;
    this.harnessWavesCompleted = 0;

    this.resetRuntimeFields();
    // Re-sync canvas backing store + derived geometry (dpr/scale/playerY/
    // dangerY) with the live playfield right after reset, so the wave/boss
    // spawned by launch()/applyCheckpoint() uses real viewport coordinates
    // instead of stale defaults. Also clears any ghost pixels from the
    // previous run (assigning canvas.width resets the bitmap).
    this.resizeCanvas();
    this.setBossTrackState(null);
    this.cfg.wordInput.value = '';
    this.lastInputValue = '';
    this.lastInputLen = 0;
    this.syncRank();
    this.updateHullUI();
    this.updateUpgradesUI();
    this.updateChargeUI();
    this.updateHUD();
    this.updateSnapStatus();
  }

  /** Called by main.ts when the player confirms launch from the hangar. */
  launch(): void {
    this.resetGame();
    const s = this.state;
    s.runMode = 'playing';
    audioEngine.startOST();
    audioEngine.launch();
    s.fxBeams.push({
      x1: this.PX, y1: this.PY, x2: this.PX, y2: 0,
      color: '#00E5FF', life: 0.45, width: 14
    });
    s.fxRings.push({
      x: this.PX, y: this.PY, r: 10,
      maxR: 180 * this.SC, color: '#00E5FF', life: 0.45
    });
    this.spawnWave(1);
    this.setLang(s.lang);
    this.focusGameInput();
  }

  /** Resume a saved TRUE 4M checkpoint with a fresh 3 HP hull. */
  resumeFromCheckpoint(): boolean {
    const cp = this.state.checkpoint ?? loadCheckpoint();
    if (!cp) return false;
    this.applyCheckpoint(cp);
    return true;
  }

  private applyCheckpoint(cp: { realTokens: number; runTime: number; wave: number; bossesDefeated: BossId[]; drones: number; railLevel: number; energyShield: boolean; shards: number; typedWordsSample: string[]; wordCount: number; nickname: string; harnessWavesCompleted?: number; totalDuplicatedWords?: number }): void {
    this.resetGame();
    const s = this.state;
    s.gameMode = 'true4m';
    s.nickname = cp.nickname || s.nickname;
    s.tokens = cp.realTokens;
    s.realTokens = cp.realTokens;
    s.runTime = cp.runTime;
    s.wave = Math.max(1, cp.wave);
    s.drones = cp.drones;
    s.railLevel = cp.railLevel;
    s.energyShield = cp.energyShield;
    s.shieldCharges = cp.energyShield ? 1 : 0;
    s.shards = cp.shards;
    s.typedWordsSample = [...cp.typedWordsSample];
    s.wordCount = cp.wordCount;
    s.totalDuplicatedWords = cp.totalDuplicatedWords ?? 0;
    s.waveWordBuffer = [];
    this.waveDuplicatedWords = [];
    this.waveKills = 0;
    this.harnessWavesCompleted = cp.harnessWavesCompleted ?? 0;
    this.harnessSpeedBonus = 1;
    s.hp = 3;
    s.comboPoints = 0;
    s.rankIdx = 0;
    s.peakRankIdx = 0;
    s.decayTimer = 1;
    this.defeatedBosses = new Set(cp.bossesDefeated);
    this.pendingRealTokens = 0;
    this.syncRank();
    this.updateHullUI();
    this.updateUpgradesUI();

    const pending = this.nextPendingBoss();
    s.runMode = 'playing';
    if (pending) {
      this.spawnBoss(pending);
    } else {
      this.spawnWave(s.wave);
    }
    this.maybeSaveCheckpoint();
    this.focusGameInput();
  }

  /** Back to the pre-start hangar (PLAY AGAIN / cert close). */
  returnToPrestart(): void {
    this.resetGame();
    this.state.runMode = 'prestart';
  }

  // =========================================================================
  // Configuration from main.ts
  // =========================================================================

  setGameMode(mode: GameMode): void {
    this.state.gameMode = mode;
  }

  setNickname(nick: string): void {
    this.state.nickname = (nick || 'ANON').toUpperCase().slice(0, NICKNAME_MAX_LEN) || 'ANON';
    const chip = this.ui.pilotChip;
    if (chip) chip.textContent = `PILOT: ${this.state.nickname}`;
  }

  setTheme(theme: Theme): void {
    this.state.theme = theme;
    document.documentElement.setAttribute('data-theme', theme);
  }

  setLang(lang: Lang): void {
    if (lang !== 'en' && lang !== 'ru') return;
    const s = this.state;
    s.lang = lang;
    const chip = this.ui.langChip;
    if (chip) chip.textContent = lang.toUpperCase();
    if (s.runMode === 'playing') {
      this.cfg.wordInput.placeholder =
        lang === 'ru'
          ? 'Печатай слова (RU/EN) + Space / Enter...'
          : 'Type words (EN/RU) + Space / Enter...';
    }
  }

  setKeyboardMode(mode: KeyboardMode): void {
    this.state.keyboardMode = mode;
  }

  /** (Re)configure SubQ credentials; recreates the Snap judge queue. */
  setSubQCredentials(apiKey: string, snapAvailable: boolean, savantAvailable = false): void {
    const key = apiKey.trim();
    const s = this.state;
    s.hasApiKey = key.length > 0;
    this.snapAvailable = snapAvailable && key.length > 0;
    this.savantAvailable = savantAvailable && key.length > 0;
    s.subqLive = this.snapAvailable;
    this.snapApiKey = key;
    this.refreshSnapQueue();
    s.snapNoul = null;
    s.snapQuality = null;
    this.lastSnapSignature = '';
    this.updateSnapStatus();
  }

  /**
   * Snap Word Check is strictly opt-in (OFF by default). The judge queue —
   * and therefore every /v1/systemone request — only exists while a key is
   * present, Snap is reachable, AND the player enabled the toggle.
   */
  private refreshSnapQueue(): void {
    this.snapQueue?.stop();
    this.snapQueue =
      this.snapAvailable && this.snapApiKey && this.state.snapEnabled === true
        ? new SnapJudgeQueue(this.snapApiKey)
        : null;
  }

  /** Toggle Snap Word Check on/off (persisted by storage layer). */
  setSnapEnabled(enabled: boolean): void {
    const s = this.state;
    s.snapEnabled = enabled === true;
    saveSnapEnabled(s.snapEnabled);
    this.refreshSnapQueue();
    this.updateSnapStatus();
  }

  setPaused(paused: boolean): void {
    if (paused && this.state.runMode === 'playing') {
      this.state.runMode = 'paused';
    } else if (!paused && this.state.runMode === 'paused') {
      this.state.runMode = 'playing';
      this.focusGameInput();
    }
  }

  isInputActive(): boolean {
    const m = this.state.runMode;
    return m === 'playing' || m === 'prestart';
  }

  // =========================================================================
  // HUD helpers
  // =========================================================================

  private cacheUi(): void {
    const ids = [
      'tokenVal', 'tokenPct', 'tokenSubMeta', 'tokenBar', 'timerVal', 'langChip',
      'hullSegs', 'rankWidget', 'rankLetter', 'rankTitle', 'rankMult', 'rankDecayFill',
      'shardBadge', 'nextUpgLabel', 'upgRatio', 'autoUpgBar', 'sysDrones', 'sysRail', 'sysShield',
      'chargeFill', 'wordInput', 'breachVignette', 'arcadeToast', 'snapStatusPill',
      'modeBadge', 'pilotChip', 'eqBars', 'twRu', 'twEn'
    ];
    for (const id of ids) this.ui[id] = $(id);
  }

  showToast(msg: string, kind: 'info' | 'warn' | 'danger' | 'success' | 'secret' = 'info'): void {
    const el = this.ui.arcadeToast;
    if (!el) return;
    const cls = kind === 'secret' ? 'success' : kind;
    el.textContent = msg;
    el.className = `arcade-toast show ${cls}`;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
  }

  private addFloatText(x: number, y: number, text: string, color = '#00E5FF', size = 12): void {
    this.state.floatTexts.push({ x, y, text, life: 1.0, maxLife: 1.0, color, size, vy: -38 });
  }

  /** Subtle plasma sparks near the ship nose while typing. */
  private spawnTypingSparks(): void {
    const s = this.state;
    if (s.runMode !== 'playing') return;
    for (let i = 0; i < 2; i++) {
      s.particles.push({
        x: this.PX + (Math.random() - 0.5) * 22 * this.SC,
        y: this.PY - (10 + Math.random() * 10) * this.SC,
        vx: (Math.random() - 0.5) * 46,
        vy: -(30 + Math.random() * 60),
        life: 0.22 + Math.random() * 0.18,
        maxLife: 0.4,
        size: (1.4 + Math.random() * 1.8) * this.SC,
        color: Math.random() < 0.6 ? '#00E5FF' : '#FF2E93',
        gravity: -30,
        shape: 'circle'
      });
    }
    if (s.particles.length > 420) s.particles.splice(0, s.particles.length - 420);
  }

  /** Brief full-screen color flash (elemental FX feedback). */
  private pushScreenFlash(color: string, alpha: number, life: number): void {
    const s = this.state;
    (s.screenFlashes ??= []).push({ color, alpha, life, maxLife: life });
  }

  /** Neon muzzle flashes at both ship pylons when a word fires. */
  private spawnMuzzleFlashes(color: string): void {
    const s = this.state;
    (s.muzzleFlashes ??= []).push(
      {
        x: this.PX - 14 * this.SC, y: this.PY - 12 * this.SC,
        color, radius: 9 * this.SC, life: 0.14, maxLife: 0.14
      },
      {
        x: this.PX + 14 * this.SC, y: this.PY - 12 * this.SC,
        color, radius: 9 * this.SC, life: 0.14, maxLife: 0.14
      }
    );
  }

  private getShipStage(): ShipStage {
    const t = this.state.tokens;
    if (t >= 3_200_000) return 5;
    if (t >= 1_800_000) return 4;
    if (t >= 800_000) return 3;
    if (t >= 200_000) return 2;
    return 1;
  }

  /** Public so main.ts can refresh the НАЧАТЬ/START highlight on boot. */
  updatePrestartHighlight(): void {
    const typed = (this.cfg.wordInput.value || '')
      .trim()
      .toUpperCase()
      .replace(/[.!?]+$/, '');
    const renderTarget = (el: HTMLElement | null, word: string) => {
      if (!el) return;
      const isPrefix = typed.length > 0 && word.startsWith(typed);
      const isExact = typed === word;
      el.innerHTML = word
        .split('')
        .map((ch, idx) => {
          let cls = 'tw-char';
          if (isExact) cls += ' ready';
          else if (isPrefix && idx < typed.length) cls += ' matched';
          return `<span class="${cls}">${ch}</span>`;
        })
        .join('');
    };
    renderTarget(this.ui.twRu, 'НАЧАТЬ');
    renderTarget(this.ui.twEn, 'START');
  }

  private updateHullUI(): void {
    const segs = this.ui.hullSegs;
    if (!segs) return;
    segs.querySelectorAll('.hull-seg').forEach((seg, i) => {
      seg.className = 'hull-seg';
      if (i < this.state.hp) {
        seg.classList.add(this.state.hp === 3 ? 'hp-3' : this.state.hp === 2 ? 'hp-2' : 'hp-1');
      }
    });
  }

  private updateChargeUI(): void {
    const fill = this.ui.chargeFill;
    if (fill) fill.style.width = `${Math.min(100, (this.cfg.wordInput.value.length / 10) * 100)}%`;
  }

  private upgradeState() {
    const s = this.state;
    return {
      hp: s.hp,
      maxHp: s.maxHp,
      drones: s.drones,
      maxDrones: MAX_DRONES,
      railLevel: s.railLevel,
      maxRailLevel: MAX_RAIL,
      energyShield: s.energyShield,
      shieldCharges: s.shieldCharges,
      overdriveCount: s.overdriveCount,
      maxOverdrives: MAX_OVERDRIVES
    };
  }

  private updateUpgradesUI(): void {
    const s = this.state;
    const shard = this.ui.shardBadge;
    if (shard) shard.textContent = `◆ ${s.shards}`;

    const next = getNextAutoUpgradeType(this.upgradeState(), s.gameMode);
    const labels: Record<string, string> = {
      repair: '+REPAIR HULL',
      drone: '+ORBITAL DRONE',
      railgun: '+RAILGUN MK',
      shield: '+ENERGY SHIELD',
      overdrive: s.gameMode === 'true4m' ? 'PLASMA NOVA' : '+50K OVERDRIVE'
    };
    const nextLabel = this.ui.nextUpgLabel;
    if (nextLabel) nextLabel.textContent = next ? labels[next] : 'MAXED';
    const ratio = this.ui.upgRatio;
    if (ratio) ratio.textContent = `${this.upgPool} / ${this.nextUpgCost} ◆`;
    const bar = this.ui.autoUpgBar;
    if (bar) bar.style.width = `${Math.min(100, (this.upgPool / this.nextUpgCost) * 100)}%`;

    const sysDrones = this.ui.sysDrones;
    if (sysDrones) {
      sysDrones.textContent = `DRN ${s.drones}`;
      sysDrones.classList.toggle('on', s.drones > 0);
    }
    const sysRail = this.ui.sysRail;
    if (sysRail) {
      sysRail.textContent = `RAIL ${s.railLevel + 1}`;
      sysRail.classList.toggle('on', s.railLevel > 0);
    }
    const sysShield = this.ui.sysShield;
    if (sysShield) {
      sysShield.textContent = s.energyShield ? 'SHD ON' : 'SHD';
      sysShield.classList.toggle('shield-on', s.energyShield);
    }
  }

  private updateHUD(): void {
    const s = this.state;
    const pct = (s.tokens / TARGET_TOKENS) * 100;

    const tokenVal = this.ui.tokenVal;
    if (tokenVal) tokenVal.textContent = formatTokens(s.tokens);
    const tokenPct = this.ui.tokenPct;
    if (tokenPct) {
      tokenPct.textContent = s.gameMode === 'true4m' ? `${pct.toFixed(4)}%` : `${pct.toFixed(1)}%`;
    }
    const tokenSub = this.ui.tokenSubMeta;
    if (tokenSub) {
      if (s.gameMode === 'true4m') {
        const wpm = s.runTime >= 2 ? Math.round((s.wordCount / Math.max(3, s.runTime)) * 60) : 0;
        const dupes = s.totalDuplicatedWords ?? 0;
        tokenSub.textContent = dupes > 0 ? `/ 4M · ${wpm} WPM · ×${dupes} DUP` : `/ 4M · ${wpm} WPM · W${s.wave}`;
      } else {
        tokenSub.textContent = '/ 4M';
      }
    }
    const tokenBar = this.ui.tokenBar;
    if (tokenBar) tokenBar.style.width = `${Math.min(100, pct)}%`;

    const timer = this.ui.timerVal;
    if (timer) timer.textContent = formatTime(s.runTime);
    const decay = this.ui.rankDecayFill;
    if (decay) decay.style.width = `${Math.max(0, (s.decayTimer ?? 1) * 100)}%`;

    const eqBars = this.ui.eqBars;
    if (eqBars) {
      const eq = audioEngine.getEq();
      eqBars.querySelectorAll('.eq-bar').forEach((bar, i) => {
        (bar as HTMLElement).style.height = `${Math.round(eq[i] * 10)}px`;
      });
    }

    const badge = this.ui.modeBadge;
    if (badge) {
      badge.textContent = s.gameMode === 'true4m' ? 'TRUE 4M · REAL x1' : 'LITE MODE';
    }
  }

  /** Public wrapper so mode changes can refresh the rank widget (REAL x1). */
  refreshRankWidget(): void {
    this.syncRank();
    this.updateHUD();
  }

  private syncRank(): void {
    const s = this.state;
    let idx = 0;
    for (let i = RANKS.length - 1; i >= 0; i--) {
      if (s.comboPoints >= RANKS[i].threshold) {
        idx = i;
        break;
      }
    }
    if (idx > s.rankIdx) {
      const w = this.ui.rankWidget;
      if (w) {
        w.classList.remove('pop');
        void w.offsetWidth;
        w.classList.add('pop');
      }
    }
    s.rankIdx = idx;
    if (idx > s.peakRankIdx) s.peakRankIdx = idx;
    audioEngine.setRank(idx);

    const r = RANKS[idx];
    const letter = this.ui.rankLetter;
    if (letter) {
      letter.textContent = r.code;
      letter.style.color = r.color;
    }
    const title = this.ui.rankTitle;
    if (title) title.textContent = r.name;
    const mult = this.ui.rankMult;
    if (mult) {
      mult.textContent = s.gameMode === 'true4m' ? 'REAL x1' : `x${r.mult}`;
      mult.style.color = r.color;
    }
    const decayFill = this.ui.rankDecayFill;
    if (decayFill) decayFill.style.background = r.color;
    const widget = this.ui.rankWidget;
    if (widget) widget.classList.toggle('rank-sss', r.code === 'SSS');
  }

  // =========================================================================
  // Snap status pill
  // =========================================================================

  private updateSnapStatus(): void {
    const pill = this.ui.snapStatusPill;
    if (!pill) return;
    const s = this.state;
    let text = 'SNAP DEMO';
    let cls = 'demo';

    if (!this.snapQueue && this.snapApiKey && this.snapAvailable) {
      // Key verified + Snap reachable, but the player left the toggle OFF.
      if (this.savantAvailable) {
        text = 'SAVANT LIVE';
        cls = 'snap-live';
      } else {
        text = 'SNAP OFF';
        cls = 'demo';
      }
    }

    if (this.snapQueue) {
      const stats = this.snapQueue.stats();
      s.snapRequests = stats.requests;
      s.snapInputTokens = stats.inputTokens;
      s.snapOutputTokens = stats.outputTokens;
      if (stats.haltedReason || stats.status === 'halted') {
        text = 'SNAP OFFLINE';
        cls = 'error';
      } else if ((s.snapBoostT ?? 0) > 0) {
        text = 'SNAP BOOST';
        cls = 'boost';
      } else if ((s.snapSpamWarnT ?? 0) > 0) {
        text = 'SNAP SPAM';
        cls = 'warn';
      } else if (stats.status === 'inflight') {
        text = 'SNAP BUSY';
        cls = 'busy';
      } else if (stats.lastNoul !== null) {
        text = `SNAP LIVE · ${Math.round(stats.lastNoul * 100)}%`;
        cls = 'snap-live';
      } else if (stats.status === 'backoff') {
        text = 'SNAP BUSY';
        cls = 'busy';
      } else {
        text = 'SNAP LIVE';
        cls = 'snap-live';
      }
    }

    const signature = `${text}|${cls}`;
    if (signature !== this.lastSnapSignature) {
      this.lastSnapSignature = signature;
      pill.textContent = text;
      pill.className = `hud-chip ${cls}`;
    }
  }

  private applySnapResult(): void {
    const q = this.snapQueue;
    if (!q) return;
    const res = q.getLastResult();
    if (!res) return;
    const s = this.state;
    if (res.coherentNoul !== null) s.snapNoul = res.coherentNoul;
    if (res.qualityScore !== null) s.snapQuality = res.qualityScore;

    const noul = res.coherentNoul;
    const quality = res.qualityScore;
    if (noul === null && quality === null) return;

    if (noul !== null && quality !== null && noul >= 0.72 && quality >= 1.8) {
      s.snapBoostT = SNAP_BOOST_SEC;
      this.showToast('SNAP BOOST +15% NEXT VOLLEY', 'success');
    } else if (noul !== null && noul < 0.35) {
      s.snapSpamWarnT = 4;
      s.comboPoints = Math.max(0, s.comboPoints - SNAP_SPAM_PENALTY);
      this.syncRank();
      this.showToast('SNAP SPAM WARNING', 'warn');
    }
    this.updateSnapStatus();
  }

  // =========================================================================
  // Checkpoint (TRUE 4M)
  // =========================================================================

  private buildCheckpoint() {
    const s = this.state;
    return {
      realTokens: s.realTokens + this.pendingRealTokens,
      runTime: s.runTime,
      wave: s.wave,
      bossesDefeated: [...this.defeatedBosses] as BossId[],
      drones: s.drones,
      railLevel: s.railLevel,
      energyShield: s.energyShield,
      shards: s.shards,
      typedWordsSample: s.typedWordsSample.slice(-200),
      wordCount: s.wordCount,
      nickname: s.nickname,
      harnessWavesCompleted: this.harnessWavesCompleted,
      totalDuplicatedWords: s.totalDuplicatedWords ?? 0
    };
  }

  private maybeSaveCheckpoint(): void {
    const s = this.state;
    if (s.gameMode !== 'true4m') return;
    if (s.wordCount <= 0) return;
    if (s.runMode !== 'playing' && s.runMode !== 'paused') return;
    const cp = this.buildCheckpoint();
    saveCheckpoint(cp);
    s.checkpoint = { ...cp, version: 1, savedAt: Date.now() };
  }

  saveCheckpointNow(): void {
    this.maybeSaveCheckpoint();
  }

  clearSavedCheckpoint(): void {
    clearCheckpoint();
    this.state.checkpoint = null;
  }

  hasCheckpoint(): boolean {
    return loadCheckpoint() !== null;
  }

  // =========================================================================
  // Input handling
  // =========================================================================

  private bindInput(): void {
    const input = this.cfg.wordInput;

    // Anti-paste (TRUE 4M): hard-block paste events.
    input.addEventListener('paste', (e) => {
      if (this.state.gameMode === 'true4m' && this.state.runMode === 'playing') {
        e.preventDefault();
        this.showToast(TRUE4M_PASTE_TOAST, 'warn');
      }
    });

    input.addEventListener('input', (e) => {
      const val = input.value;

      // Anti-paste: reject sudden multi-char jumps outside IME composition.
      if (this.state.gameMode === 'true4m' && this.state.runMode === 'playing') {
        const composing = (e as InputEvent).isComposing;
        const delta = val.length - this.lastInputLen;
        if (!composing && delta > 4) {
          input.value = this.lastInputValue;
          this.showToast(TRUE4M_PASTE_TOAST, 'warn');
          this.updateChargeUI();
          return;
        }
      }

      if (val.length === 1) this.wordStartTime = performance.now();
      if (/[а-яё]/i.test(val)) this.setLang('ru');
      else if (/[a-z]/i.test(val)) this.setLang('en');
      const lastCh = val.slice(-1);
      audioEngine.keyTick(val.length, /[A-ZА-ЯЁ]/.test(lastCh));
      this.spawnTypingSparks();
      this.updateChargeUI();
      if (this.state.runMode === 'prestart') this.updatePrestartHighlight();

      if ((val.endsWith(' ') || val.endsWith('.')) && val.trim().length > 0) {
        const isDot = val.endsWith('.');
        this.submitInput(val.trim(), isDot);
      }

      this.lastInputValue = input.value;
      this.lastInputLen = input.value.length;
    });

    input.addEventListener('keydown', (e) => {
      if (!this.isInputActive()) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        this.submitInput(input.value, false);
      }
    });

    // Keep focus on the word input in native mode — but never steal it
    // from hangar fields, modal controls, or buttons inside the overlays
    // (the prestart overlay lives inside the playfield).
    const keepFocus = (e: Event) => {
      if (
        this.state.keyboardMode !== 'native' ||
        !this.isInputActive() ||
        this.cfg.isModalOpen()
      ) {
        return;
      }
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.closest('.prestart-overlay, .overlay, .kbd-height-popover') ||
          t.closest('input, textarea, select, button, a, [contenteditable]'))
      ) {
        return;
      }
      e.preventDefault();
      this.focusGameInput();
    };
    this.cfg.playfield.addEventListener('mousedown', keepFocus);
    this.cfg.playfield.addEventListener('touchstart', keepFocus, { passive: false });

    input.addEventListener('blur', () => {
      if (this.state.keyboardMode === 'native' && this.state.runMode === 'playing') {
        setTimeout(() => {
          if (
            this.state.keyboardMode === 'native' &&
            this.state.runMode === 'playing' &&
            !this.cfg.isModalOpen()
          ) {
            this.focusGameInput();
            if (window.scrollY !== 0) window.scrollTo(0, 0);
          }
        }, 15);
      }
    });
  }

  focusGameInput(): void {
    const input = this.cfg.wordInput;
    if (this.state.keyboardMode !== 'native') return;
    if (!this.isInputActive()) return;
    if (this.cfg.isModalOpen()) return;
    const ae = document.activeElement as HTMLElement | null;
    if (ae && ae !== input && this.isEditableFocused()) return;
    input.focus({ preventScroll: true });
  }

  private isEditableFocused(): boolean {
    const ae = document.activeElement as HTMLElement | null;
    if (!ae) return false;
    return (
      ae instanceof HTMLInputElement ||
      ae instanceof HTMLTextAreaElement ||
      ae instanceof HTMLSelectElement ||
      ae.isContentEditable === true
    );
  }

  /** Entry point used by both native input and the docked keyboard. */
  submitInput(rawInput: string, forceFinisher = false): void {
    const raw = (rawInput || '').trim();
    const clean = raw.replace(/[.!?]+$/, '').trim();
    const upper = clean.toUpperCase();

    if (this.state.runMode === 'prestart') {
      if (upper === 'НАЧАТЬ') {
        this.cfg.wordInput.value = '';
        this.lastInputValue = '';
        this.lastInputLen = 0;
        this.setLang('ru');
        this.cfg.onLaunchRequest('ru');
        return;
      }
      if (upper === 'START') {
        this.cfg.wordInput.value = '';
        this.lastInputValue = '';
        this.lastInputLen = 0;
        this.setLang('en');
        this.cfg.onLaunchRequest('en');
        return;
      }
      this.cfg.wordInput.value = '';
      this.lastInputValue = '';
      this.lastInputLen = 0;
      this.updateChargeUI();
      this.updatePrestartHighlight();
      this.showToast('TYPE "НАЧАТЬ" OR "START"', 'warn');
      return;
    }

    if (this.state.runMode === 'playing') {
      this.fireWord(rawInput, forceFinisher);
    }
  }

  /** Called by the docked keyboard after mutating wordInput.value. */
  notifyDockedInput(): void {
    const val = this.cfg.wordInput.value;
    this.lastInputValue = val;
    this.lastInputLen = val.length;
    if (val.length === 1) this.wordStartTime = performance.now();
    const lastCh = val.slice(-1);
    audioEngine.keyTick(val.length, /[A-ZА-ЯЁ]/.test(lastCh));
    this.spawnTypingSparks();
    this.updateChargeUI();
    if (this.state.runMode === 'prestart') this.updatePrestartHighlight();
  }

  // =========================================================================
  // Firing words
  // =========================================================================

  private fireWord(rawInput: string, forceFinisher = false): void {
    const s = this.state;
    if (s.runMode !== 'playing') return;
    audioEngine.startOST();

    const raw = (rawInput || '').trim();
    this.cfg.wordInput.value = '';
    this.lastInputValue = '';
    this.lastInputLen = 0;
    this.updateChargeUI();

    const isFinisher = forceFinisher || /[.!?]$/.test(raw);
    const cleanRaw = raw.replace(/[.!?]+$/, '').trim();
    this.lastCombatWord = cleanRaw;

    if (/[а-яё]/i.test(cleanRaw)) this.setLang('ru');
    else if (/[a-z]/i.test(cleanRaw)) this.setLang('en');

    const lower = cleanRaw.toLowerCase();
    const hasEmoji = EMOJI_KEYS.some((e) => cleanRaw.includes(e));

    // ---- TRUE 4M: account every genuinely typed word ----
    // Real tokens are buffered while a boss is active and flushed on defeat.
    const accountTypedWord = (): void => {
      if (!cleanRaw) return;
      const real = countRealTokens(cleanRaw);
      s.wordCount += 1;
      if (s.typedWords.length < 180) s.typedWords.push(cleanRaw);
      if (s.typedWordsSample.length < 200) s.typedWordsSample.push(cleanRaw);
      (s.waveWordBuffer ??= []).push(cleanRaw);
      s.combatLog.push(`${formatTime(s.runTime)} ${cleanRaw}`.slice(0, 120));
      if (s.combatLog.length > 400) s.combatLog.splice(0, s.combatLog.length - 400);
      if (s.gameMode === 'true4m') {
        if (s.boss) {
          this.pendingRealTokens += real;
        } else {
          s.realTokens += real;
          this.addTokens(computeWordTokenGain(cleanRaw, 'true4m'));
        }
      } else {
        s.realTokens += real;
      }
      this.snapQueue?.push(cleanRaw, { sentenceFinisher: isFinisher });
      if (s.gameMode === 'true4m' && s.wordCount % CHECKPOINT_EVERY_WORDS === 0) {
        this.maybeSaveCheckpoint();
      }
    };

    // ================= BOSS FIGHT INPUT HANDLING =================
    if (s.boss) {
      const b = s.boss;
      if (b.phase === 'intro' || b.phase === 'dying' || b.phase === 'dead') return;

      if (b.phase === 'attacking' && b.requiredAction) {
        const grp = DEFENSE_GROUPS[b.requiredAction];
        if (grp && grp.accept.has(lower)) {
          accountTypedWord();
          this.armBossDefense(b.requiredAction);
          return;
        } else if (cleanRaw && !b.armedDefense) {
          // Genuinely typed word — counts toward real tokens even though
          // it failed to arm the required defense.
          accountTypedWord();
          audioEngine.jam();
          this.showToast(`TYPE: ${b.requiredPrompt ?? ''}`, 'warn');
          return;
        }
      } else if (b.phase === 'exhausted') {
        if (!cleanRaw) return;
        if (!hasEmoji && isGibberish(cleanRaw, s.typedWords)) {
          audioEngine.jam();
          this.showToast('SYNTAX JAM!', 'danger');
          return;
        }
        accountTypedWord();

        s.comboPoints += 9 + Math.min(10, cleanRaw.length);
        s.decayTimer = 1;
        this.syncRank();

        const isSecretCrit = hasEmoji || SECRET_BOSS_FX_WORDS.has(lower);
        const lettersOnly = cleanRaw.replace(/[^a-zA-Zа-яА-ЯёЁ]/g, '');
        const capsBonus =
          lettersOnly.length >= 2 && lettersOnly === lettersOnly.toUpperCase() ? 1.3 : 1.0;

        const baseDmg = (11 + Math.min(10, cleanRaw.length) + s.railLevel * 2.5) * capsBonus;
        const finalDmg = isSecretCrit ? baseDmg * 2.6 : baseDmg;
        const col = isSecretCrit ? '#FF2E93' : SUBQ_SHOT_COLORS[s.typedWords.length % 4];

        if (isSecretCrit) {
          audioEngine.explosion(true);
          s.fxRings.push({
            x: b.x ?? this.W / 2, y: b.y ?? 60,
            r: 8, maxR: 130 * this.SC, color: '#FF2E93', life: 0.4
          });
          this.showToast('SECRET FX CRIT! 2.6x', 'success');
        } else {
          audioEngine.fire(cleanRaw.length * 0.25);
        }
        this.launchBoltToBoss(
          { x: b.x ?? this.W / 2, y: b.y ?? 60 },
          col,
          finalDmg,
          isSecretCrit ? `CRIT -${Math.round(finalDmg)}` : ''
        );
        return;
      }
      return;
    }

    // ================= REGULAR WAVE INPUT HANDLING =================
    if (hasEmoji) {
      const em = EMOJI_KEYS.find((e) => cleanRaw.includes(e));
      this.showToast(`HIDDEN ARSENAL // ${em}`, 'success');
      accountTypedWord();
      s.comboPoints += 14;
      s.decayTimer = 1;
      this.syncRank();
      const alive = s.invaders.filter((i) => i.alive && !i.wordObj);
      const cx = this.W / 2;
      const cy = alive.length ? alive[alive.length - 1].y : this.H * 0.4;
      if (em === '⚡') {
        this.triggerElementalEffect(
          { fx: 'lightning', color: '#00E5FF' } as WordEntry, cx, cy, 10, cleanRaw
        );
      } else if (em === '🔥') {
        audioEngine.explosion(true);
        s.fxBeams.push({
          x1: 0, y1: cy, x2: this.W, y2: cy,
          color: '#FF2E93', life: 0.45, width: 12
        });
        alive.forEach((inv) => {
          if (Math.abs(inv.y - cy) < 34 * this.SC) this.destroyInvader(inv, 1.6);
        });
      } else if (em === '🧨' || em === '💥' || em === '💣') {
        this.triggerElementalEffect(
          { fx: 'explosion', color: '#FFB800' } as WordEntry,
          cx, cy, em === '💥' ? 14 : 10, cleanRaw
        );
      } else if (em === '🚀') {
        audioEngine.finisher();
        alive.slice(-5).forEach((t, idx) =>
          this.launchBoltInvader(t, '#FFB800', 1.4, false, idx % 2 === 0 ? -1 : 1)
        );
      }
      return;
    }

    if (!cleanRaw) {
      if (isFinisher) {
        this.freezeDecayTimer = 3.5;
        s.decayTimer = 1;
        audioEngine.finisher();
        this.showToast('SENTENCE FINISHER // COMBO LOCKED', 'info');
        s.invaders
          .filter((i) => i.alive && !i.wordObj)
          .slice(-3)
          .forEach((t, idx) =>
            this.launchBoltInvader(t, SUBQ_SHOT_COLORS[idx % 4], 1.2, false, idx % 2 === 0 ? -1 : 1)
          );
      }
      return;
    }

    const nearDanger = s.invaders.some((i) => i.alive && i.y > this.H * 0.58);
    if (PANIC_WORDS.has(lower) && nearDanger && this.panicUses < 3) {
      accountTypedWord();
      this.panicUses++;
      this.shake = 15;
      audioEngine.explosion(true);
      const alive = s.invaders.filter((i) => i.alive);
      const ys = [...new Set(alive.map((i) => Math.round(i.y / 12) * 12))].sort((a, b) => b - a);
      const wipeYs = new Set(ys.slice(0, 2));
      alive.forEach((inv) => {
        if (wipeYs.has(Math.round(inv.y / 12) * 12)) this.destroyInvader(inv, 1.5);
      });
      s.fxRings.push({
        x: this.PX, y: this.PY, r: 10,
        maxR: this.W * 0.65, color: '#FF2E93', life: 0.55
      });
      this.showToast(`HIDDEN PROTOCOL: PANIC WIPE (${this.panicUses}/3)`, 'success');
      return;
    }

    const lettersOnly = cleanRaw.replace(/[^a-zA-Zа-яА-ЯёЁ]/g, '');
    const isAllCaps = lettersOnly.length >= 2 && lettersOnly === lettersOnly.toUpperCase();
    let dmgMult = isAllCaps ? 1.3 : 1.0;
    if (isAllCaps) this.showToast('OVERCLOCK +30%', 'success');

    const elapsedMs = performance.now() - this.wordStartTime;
    if (
      cleanRaw.length >= 6 &&
      elapsedMs > 0 &&
      elapsedMs < 260 &&
      s.keyboardMode === 'native'
    ) {
      dmgMult *= 0.3;
      this.showToast('AUTO-PILOT (-70%)', 'warn');
    }

    if (isGibberish(cleanRaw, s.typedWords)) {
      audioEngine.jam();
      const dropIdx = Math.max(0, s.rankIdx - 1);
      s.comboPoints = RANKS[dropIdx].threshold;
      this.syncRank();
      this.showToast('SYNTAX JAM! COHERENT WORDS ONLY', 'danger');
      return;
    }

    accountTypedWord();
    this.lastWord = lower;
    s.lastWord = lower;

    s.comboPoints += 8 + Math.min(12, cleanRaw.length);
    s.decayTimer = 1;
    this.syncRank();

    const wordMatch = s.invaders.find(
      (i) =>
        i.alive &&
        i.wordObj &&
        (i.wordObj.en.toLowerCase() === lower || i.wordObj.ru.toLowerCase() === lower)
    );
    const shotColor = wordMatch
      ? wordMatch.wordObj!.color
      : s.rankIdx >= 6
        ? SUBQ_SHOT_COLORS[Math.floor(this.TM * 10) % 4]
        : SUBQ_SHOT_COLORS[s.typedWords.length % SUBQ_SHOT_COLORS.length];

    if (isFinisher) {
      this.freezeDecayTimer = 3.5;
      audioEngine.finisher();
      this.showToast('SENTENCE FINISHER // +VOLLEY', 'info');
    } else {
      audioEngine.wordFire(cleanRaw.length, isAllCaps, !!wordMatch);
      this.spawnMuzzleFlashes(shotColor);
    }

    // SNAP BOOST: +15% on the next volley, consumed on use.
    if ((s.snapBoostT ?? 0) > 0) {
      dmgMult *= SNAP_BOOST_MULT;
      s.snapBoostT = 0;
      this.updateSnapStatus();
    }

    if (wordMatch) {
      this.launchBoltInvader(wordMatch, wordMatch.wordObj!.color, dmgMult * 1.4, true, 0, cleanRaw);
      return;
    }

    const regulars = s.invaders
      .filter((i) => i.alive && !i.wordObj)
      .sort((a, b) => b.y - a.y);
    const target = regulars[0] || s.invaders.find((i) => i.alive) || null;

    const shots = isFinisher ? 3 : 1 + Math.min(2, s.drones);
    for (let i = 0; i < shots; i++) {
      const t = regulars[i] || target;
      if (t) this.launchBoltInvader(t, shotColor, dmgMult, false, i % 2 === 0 ? -1 : 1);
    }
  }

  // =========================================================================
  // Tokens / upgrades / damage
  // =========================================================================

  private addTokens(amount: number): void {
    const s = this.state;
    if (s.boss || s.runMode !== 'playing') return;
    let next = s.tokens + amount;

    for (const m of BOSS_MILESTONES) {
      if (!this.defeatedBosses.has(m.id) && next >= m.at) {
        s.realTokens = Math.max(s.realTokens, m.at);
        // TRUE 4M: tokens mirror realTokens 1:1 — never clamp below the
        // real count when a milestone triggers mid-flush.
        s.tokens = s.gameMode === 'true4m' ? Math.max(m.at, s.realTokens) : m.at;
        this.spawnBoss(m.id);
        return;
      }
    }
    s.tokens = Math.min(
      TARGET_TOKENS,
      s.gameMode === 'true4m' ? Math.max(next, s.realTokens) : next
    );
    if (s.tokens >= TARGET_TOKENS && this.defeatedBosses.has('subq')) {
      this.triggerOutro();
    }
  }

  private nextPendingBoss(): BossId | null {
    const s = this.state;
    for (const m of BOSS_MILESTONES) {
      if (!this.defeatedBosses.has(m.id) && s.tokens >= m.at) return m.id;
    }
    return null;
  }

  private collectShards(val: number): void {
    const s = this.state;
    s.shards += val;
    this.upgPool += val;

    while (this.upgPool >= this.nextUpgCost) {
      this.upgPool -= this.nextUpgCost;
      const upg = getNextAutoUpgradeType(this.upgradeState(), s.gameMode);
      this.upgStep++;
      this.nextUpgCost = Math.round(this.nextUpgCost * 1.38 + 4);
      audioEngine.upgrade();

      if (upg === 'repair') {
        s.hp = Math.min(s.maxHp, s.hp + 1);
        this.updateHullUI();
        this.showToast(`AUTO-REPAIR // HULL ${s.hp}/3`, 'info');
      } else if (upg === 'drone') {
        s.drones = Math.min(MAX_DRONES, s.drones + 1);
        this.showToast(`AUTO-UPGRADE // +1 DRONE (${s.drones}/${MAX_DRONES})`, 'info');
      } else if (upg === 'railgun') {
        s.railLevel = Math.min(MAX_RAIL, s.railLevel + 1);
        this.showToast(`AUTO-UPGRADE // RAILGUN MK.${s.railLevel + 1}`, 'info');
      } else if (upg === 'shield') {
        s.energyShield = true;
        s.shieldCharges = 1;
        this.showToast('AUTO-UPGRADE // ENERGY SHIELD ONLINE', 'info');
      } else if (upg === 'overdrive') {
        s.overdriveCount += 1;
        if (s.gameMode === 'true4m') {
          // TRUE 4M: Shield Recharge + Hull Repair + Plasma Nova Wave Clear.
          s.energyShield = true;
          s.shieldCharges = 1;
          s.hp = Math.min(s.maxHp, s.hp + 1);
          this.plasmaNovaWaveClear();
          this.updateHullUI();
          this.showToast('PLASMA NOVA // SHIELD + HULL + WAVE CLEAR', 'success');
        } else {
          this.addTokens(50_000);
          this.showToast('AUTO-OVERDRIVE // +50K TOKENS', 'success');
        }
      }
      s.fxRings.push({
        x: this.PX, y: this.PY, r: 8,
        maxR: 95 * this.SC, color: '#00E5FF', life: 0.4
      });
      this.updateUpgradesUI();
    }
    this.updateUpgradesUI();
  }

  /** TRUE 4M overdrive payoff: wipe the wave with zero virtual tokens. */
  private plasmaNovaWaveClear(): void {
    const s = this.state;
    const alive = s.invaders.filter((i) => i.alive);
    for (const inv of alive) {
      this.shatterVoxel(inv.x, inv.y, inv.wordObj ? inv.wordObj.color : '#00E5FF', 12);
      inv.alive = false;
      const dropCount = inv.wordObj ? 3 : 2;
      for (let i = 0; i < dropCount; i++) {
        s.shardDrops.push({
          x: inv.x + (Math.random() - 0.5) * 14,
          y: inv.y + (Math.random() - 0.5) * 14,
          vx: 0, vy: 0,
          value: 2 + Math.floor(s.rankIdx * 0.5),
          life: 1,
          magnetized: false,
          color: '#FFB800'
        });
      }
    }
    s.fxRings.push({
      x: this.W / 2, y: this.H * 0.35, r: 20,
      maxR: this.W * 0.7, color: '#FFB800', life: 0.6
    });
    this.shake = Math.max(this.shake, 10);
    audioEngine.explosion(true);
  }

  private shatterVoxel(x: number, y: number, color: string, count = 10): void {
    const s = this.state;
    for (let i = 0; i < count; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 40 + Math.random() * 140;
      s.particles.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 20,
        life: 0.55 + Math.random() * 0.35,
        maxLife: 0.9,
        size: (2.5 + Math.random() * 3.5) * this.SC,
        color,
        gravity: 140,
        shape: 'square'
      });
    }
  }

  private destroyInvader(inv: Invader, bonusMult = 1): void {
    const s = this.state;
    if (!inv.alive) return;
    inv.alive = false;
    this.waveKills++;
    const col = inv.wordObj ? inv.wordObj.color : '#00E5FF';
    this.shatterVoxel(inv.x, inv.y, col, inv.wordObj ? 16 : 9);

    const dropCount = inv.wordObj ? 3 : s.gameMode === 'true4m' ? 2 : 1;
    for (let i = 0; i < dropCount; i++) {
      s.shardDrops.push({
        x: inv.x + (Math.random() - 0.5) * 14,
        y: inv.y + (Math.random() - 0.5) * 14,
        vx: 0, vy: 0,
        value: 2 + Math.floor(s.rankIdx * 0.5),
        life: 1,
        magnetized: false,
        color: '#FFB800'
      });
    }

    const gain = computeInvaderTokenGain(
      !!inv.wordObj,
      s.railLevel,
      RANKS[s.rankIdx].mult,
      bonusMult,
      s.gameMode
    );
    if (gain > 0) {
      this.addTokens(gain);
      this.addFloatText(inv.x, inv.y - 6, `+${formatTokens(gain)}`, col, 10);
    } else {
      // TRUE 4M: kills pay shards + style, never virtual tokens.
      this.addFloatText(inv.x, inv.y - 6, `◆ +${dropCount * 2}`, '#FFB800', 10);
    }
    if (s.gameMode === 'true4m' && s.wordCount > 0 && s.invaders.every((i) => !i.alive)) {
      this.maybeSaveCheckpoint();
    }
  }

  private takePlayerDamage(breacher: Invader | null = null): void {
    const s = this.state;
    if (s.runMode !== 'playing') return;

    if (s.energyShield) {
      s.energyShield = false;
      s.shieldCharges = 0;
      this.invulnTimer = 1.25;
      if (breacher) this.destroyInvader(breacher, 0.5);
      s.fxRings.push({
        x: this.PX, y: this.PY, r: 10,
        maxR: 170 * this.SC, color: '#10B981', life: 0.45
      });
      audioEngine.upgrade();
      this.showToast('ENERGY SHIELD ABSORBED HIT!', 'info');
      this.updateUpgradesUI();
      return;
    }

    s.hp = Math.max(0, s.hp - 1);
    this.invulnTimer = 1.3;
    this.shake = 12;
    audioEngine.breach();
    const vignette = this.ui.breachVignette;
    if (vignette) {
      vignette.classList.add('show');
      setTimeout(() => vignette.classList.remove('show'), 260);
    }

    const newIdx = Math.max(0, s.rankIdx - 2);
    s.comboPoints = RANKS[newIdx].threshold;
    this.syncRank();

    if (breacher) {
      this.destroyInvader(breacher, 0);
      const pushDist = Math.max(48, this.H * 0.2);
      s.invaders.forEach((inv) => {
        if (inv.alive) inv.y = Math.max(28, inv.y - pushDist);
      });
    }
    s.fxRings.push({
      x: this.PX, y: this.PY, r: 10,
      maxR: 220 * this.SC, color: '#EF4444', life: 0.5
    });
    this.showToast(`HULL BREACH! -1 HP (${s.hp}/3)`, 'danger');
    this.updateHullUI();
    this.updateUpgradesUI();

    if (s.hp <= 0) this.triggerGameOver();
  }

  // =========================================================================
  // Waves
  // =========================================================================

  private spawnWave(num: number, directive?: HarnessDirective | null): void {
    // Defensive: coordinates below MUST be computed from the live playfield
    // size, never from a stale/reset default (see resetRuntimeFields).
    this.resizeCanvas();
    const s = this.state;
    s.wave = num;
    s.invaders = [];
    this.formationDir = 1;
    this.harnessSpeedBonus = directive
      ? Math.max(1, Math.min(1.25, directive.speedBonus || 1))
      : 1;
    // Fresh per-wave transcript buffers for the Harness exchange.
    s.waveWordBuffer = [];
    this.waveDuplicatedWords = [];
    this.waveKills = 0;

    // Dynamic enemy count: grows smoothly with tokens/wave progress
    // (desktop up to 48, mobile up to 28; word enemies 3..7 / 2..5).
    const form = computeWaveFormation(num, s.tokens, this.W, s.gameMode);
    const cols = form.cols;
    const rows = form.rows;
    const padX = Math.max(24, this.W * 0.07);
    const availW = Math.max(160, this.W - padX * 2);
    const spacingX = Math.min(64 * this.SC, availW / Math.max(1, cols - 1));
    const startX = (this.W - spacingX * (cols - 1)) / 2;

    const topY = Math.max(30, this.H * 0.13);
    const maxH = Math.max(55, (this.DY - topY) * 0.56);
    const spacingY = Math.min(40 * this.SC, maxH / Math.max(1, rows));

    const formation = directive?.formation ?? 'phalanx';
    const centerC = (cols - 1) / 2;

    // Directive special words get priority: matching WORD_BANK entries are
    // dealt to word enemies before random picks.
    const bankQueue: WordEntry[] = [];
    if (directive?.specialWords?.length) {
      const wanted = new Set(directive.specialWords.map((w) => w.trim().toUpperCase()));
      for (const we of WORD_BANK) {
        if (wanted.has(we.en.toUpperCase()) || wanted.has(we.ru.toUpperCase())) {
          bankQueue.push(we);
        }
      }
    }
    const used = new Set<number>();
    let bankIdx = 0;
    const pickWord = (): WordEntry => {
      if (bankIdx < bankQueue.length) return bankQueue[bankIdx++];
      for (let tries = 0; tries < 14; tries++) {
        const idx = Math.floor(Math.random() * WORD_BANK.length);
        if (!used.has(idx)) {
          used.add(idx);
          return WORD_BANK[idx];
        }
      }
      return WORD_BANK[0];
    };

    const total = cols * rows;
    const wordSlots = new Set<number>();
    if (formation === 'fortress') {
      // Word guards ring the armored core: alternate outer columns per row.
      for (let i = 0; i < form.wordEnemyCount; i++) {
        const r = Math.min(rows - 1, Math.floor((i * rows) / Math.max(1, form.wordEnemyCount)));
        const c = i % 2 === 0 ? 0 : cols - 1;
        wordSlots.add(Math.min(total - 1, r * cols + c));
      }
    } else {
      for (let i = 0; i < form.wordEnemyCount; i++) {
        const idx =
          form.wordEnemyCount === 1
            ? 0
            : Math.round((i * (total - 1)) / (form.wordEnemyCount - 1));
        wordSlots.add(Math.min(total - 1, idx));
      }
    }

    const types: InvaderType[] = ['octopus', 'crab', 'squid'];
    let idx = 0;
    for (let r = 0; r < rows; r++) {
      const type = types[Math.min(r, types.length - 1)];
      for (let c = 0; c < cols; c++, idx++) {
        let x = startX + c * spacingX;
        let y = topY + r * spacingY;
        const dc = Math.abs(c - centerC);

        if (formation === 'swarm') {
          // Staggered tight waves.
          x += (r % 2 === 1 ? spacingX * 0.22 : -spacingX * 0.1);
          y = topY + r * spacingY * 0.86;
        } else if (formation === 'pincer') {
          // Dense wings with a center notch: middle rows shove center
          // cells outward, opening a gap at the heart of the formation.
          const wing = c < centerC ? -1 : 1;
          const notch = dc <= 1 && r > 0 ? 1.5 : 0;
          x += wing * notch * spacingX;
          y = topY + r * spacingY * 0.9;
        } else if (formation === 'chevron') {
          // V opening upward — rows bow toward the center column.
          y += dc * spacingY * 0.55;
        }

        // Keep every invader strictly inside visible playfield bounds.
        x = Math.max(padX, Math.min(this.W - padX, x));
        y = Math.max(topY - spacingY * 0.4, Math.min(this.DY - 40, y));

        let wordObj: WordEntry | null = null;
        let hp = 1;
        let maxHp = 1;
        if (wordSlots.has(idx)) {
          wordObj = pickWord();
          hp = 2;
          maxHp = 2;
        }
        if (
          formation === 'fortress' &&
          !wordObj &&
          dc <= 1 &&
          r >= 1 &&
          r <= rows - 2
        ) {
          hp = 2; // armored core
          maxHp = 2;
        }
        s.invaders.push({
          id: this.nextInvaderId++,
          type,
          alive: true,
          isWordEnemy: !!wordObj,
          wordObj,
          x,
          y,
          hp,
          maxHp,
          frame: 0,
          freezeT: 0,
          hitT: 0,
          scoreValue: wordObj ? 1650 : 540
        });
      }
    }
    if (s.gameMode === 'true4m' && s.wordCount > 0) this.maybeSaveCheckpoint();
  }

  // =========================================================================
  // SubQ Harness opponent loop
  // =========================================================================

  /**
   * Wave fully cleared -> package the accumulated wave transcript, let the
   * Harness opponent "read" it (TRUE 4M context-token gain), then spawn the
   * next wave shaped by the returned directive. Race-guarded so reset /
   * boss / game-over can never apply a stale response.
   */
  private onWaveCleared(): void {
    const s = this.state;
    if (s.boss || s.harnessPending || s.runMode !== 'playing') return;
    s.harnessPending = true;
    audioEngine.harnessSend();
    this.showToast('SENDING WAVE TO SUBQ HARNESS...', 'info');

    if (s.gameMode === 'true4m') {
      const bufferTokens = (s.waveWordBuffer ?? []).reduce(
        (a, w) => a + countRealTokens(w),
        0
      );
      const dupTokens = this.waveDuplicatedWords.reduce(
        (a, w) => a + countRealTokens(w),
        0
      );
      const gain = computeHarnessWaveTokenGain({
        wave: s.wave,
        playerWaveTokens: Math.max(0, bufferTokens - dupTokens),
        duplicatedBonusTokens: dupTokens,
        enemiesKilled: this.waveKills,
        currentTokens: s.tokens
      });
      s.realTokens += gain.totalWaveContextTokens;
      this.addTokens(gain.totalWaveContextTokens);
      this.maybeSaveCheckpoint();
    }

    // A boss spawned or the run ended during the token flush — do NOT
    // spawn a regular wave over the boss fight / warp outro.
    if (s.boss || s.tokens >= TARGET_TOKENS || s.runMode !== 'playing') {
      s.harnessPending = false;
      return;
    }

    const req: HarnessWaveRequest = {
      waveNumber: s.wave,
      nextWaveNumber: s.wave + 1,
      mode: s.gameMode,
      lang: s.lang,
      nickname: s.nickname,
      waveWords: [...(s.waveWordBuffer ?? [])],
      duplicatedSpecWords: [...this.waveDuplicatedWords],
      enemiesKilled: this.waveKills,
      currentTokens: s.tokens,
      targetTokens: TARGET_TOKENS,
      recentHistorySummary: s.combatLog.slice(-12).join(' | ')
    };
    const seq = ++this.harnessSeq;
    const waveAtRequest = s.wave;
    void requestNextWaveFromHarness(this.snapApiKey, req)
      .then((directive) => {
        const st = this.state;
        st.harnessPending = false;
        if (
          this.destroyed ||
          seq !== this.harnessSeq ||
          st.runMode !== 'playing' ||
          st.boss ||
          st.wave !== waveAtRequest
        ) {
          return;
        }
        st.lastHarnessDirective = directive;
        this.harnessWavesCompleted++;
        audioEngine.harnessSpawn();
        this.cfg.onHarnessDirective?.(directive);
        this.spawnWave(st.wave + 1, directive);
      })
      .catch(() => {
        const st = this.state;
        st.harnessPending = false;
        if (
          !this.destroyed &&
          st.runMode === 'playing' &&
          !st.boss &&
          st.wave === waveAtRequest
        ) {
          this.spawnWave(st.wave + 1, null);
        }
      });
  }

  // =========================================================================
  // Boss lifecycle (strict <=120s)
  // =========================================================================

  /** Keep audio track + UI label in sync with the active boss (or waves). */
  private setBossTrackState(bossId: BossId | null): void {
    const s = this.state;
    s.activeBossTrack = bossId;
    audioEngine.setBossTrack(bossId);
    this.cfg.onBossTrack?.(bossId);
  }

  private spawnBoss(bossId: BossId): void {
    const s = this.state;
    const cfg = BOSS_CONFIGS[bossId];
    if (!cfg) return;
    // Defensive: boss x/targetY below derive from W/H/DY — re-sync first.
    this.resizeCanvas();
    s.invaders = [];
    s.blockShieldActive = false;
    this.setBossTrackState(bossId);
    audioEngine.bossIntro();

    const targetY = Math.max(58, Math.min(this.DY - 76, this.H * 0.28));
    s.boss = {
      ...cfg,
      id: bossId,
      config: cfg,
      hp: cfg.maxHp,
      maxHp: cfg.maxHp,
      attacksPerCycle: 3,
      attacksDone: 0,
      x: this.W / 2,
      y: -90,
      targetY,
      startX: this.W / 2,
      startY: -90,
      targetX: this.W / 2,
      phase: 'intro',
      elapsed: 0,
      dieT: 0,
      introTimer: BOSS_INTRO_SEC,
      introDuration: BOSS_INTRO_SEC,
      deathTimer: 0,
      deathBoomAccum: 0,
      attacksLeft: 3,
      attackTimer: 0,
      attackDuration: this.isTouchDevice ? BOSS_TOUCH_ATTACK_TIMER_SEC : BOSS_ATTACK_TIMER_SEC,
      exhaustTimer: 0,
      exhaustDuration: BOSS_EXHAUSTED_SEC,
      requiredAction: null as unknown as DefenseAction,
      requiredPrompt: '',
      armedDefense: null,
      phaseLabel: 'SOLAR FLARE',
      damageDealt: 0,
      totalAttacks: 0
    };
    this.showToast(`INCOMING BOSS: ${cfg.name}`, 'danger');
  }

  private queueNextBossAttack(): void {
    const b = this.state.boss;
    if (!b) return;
    const pool = b.config.defenses;
    const action = pool[Math.floor(Math.random() * pool.length)];
    const group = DEFENSE_GROUPS[action];
    const labels = this.state.lang === 'ru' ? group.ruLabels : group.enLabels;
    const pacing = getBossPacingState(b.elapsed ?? 0);
    const prevPhase = b.phase;
    b.phase = 'attacking';
    b.requiredAction = action;
    b.requiredPrompt = labels[Math.floor(Math.random() * labels.length)];
    b.armedDefense = null;
    b.attackDuration = this.isTouchDevice
      ? BOSS_TOUCH_ATTACK_TIMER_SEC
      : BOSS_ATTACK_TIMER_SEC;
    b.attackTimer = b.attackDuration;
    // attacksLeft counts down the attacks in the CURRENT cycle. It is only
    // (re)armed when a fresh cycle begins — after intro or after an
    // exhausted window — never between attacks of the same cycle, or the
    // boss could never be exhausted/defeated.
    if (prevPhase === 'exhausted' || prevPhase === 'intro' || (b.attacksLeft ?? 0) <= 0) {
      b.attacksLeft = pacing.attacksPerCycle;
    }
    b.phaseLabel = pacing.phaseLabel;
  }

  private armBossDefense(action: DefenseAction): void {
    const b = this.state.boss;
    if (!b || b.armedDefense) return;
    b.armedDefense = action;
    audioEngine.arm();

    if (action === 'defend') {
      this.state.blockShieldActive = true;
      this.showToast(
        this.state.lang === 'ru' ? 'ЩИТ ПОДНЯТ // ОЖИДАНИЕ УДАРА' : 'SHIELD UP // BRACING!',
        'info'
      );
    } else {
      this.showToast(
        this.state.lang === 'ru' ? 'ЗАЩИТА ГОТОВА!' : 'DEFENSE ARMED!',
        'info'
      );
    }
  }

  private resolveBossShot(): void {
    const s = this.state;
    const b = s.boss;
    if (!b) return;
    const px = this.PX;
    const py = this.PY;
    const bx = b.x ?? this.W / 2;
    const by = b.y ?? 60;
    const armed = b.armedDefense;

    if (!armed) {
      s.fxBeams.push({
        x1: bx, y1: by + 24 * this.SC, x2: px, y2: py,
        color: b.config.beamColor, life: 0.45, width: 14
      });
      this.takePlayerDamage(null);
      if (s.runMode !== 'playing') return;
    } else if (armed === 'dodge') {
      audioEngine.dodge();
      const dir = Math.random() < 0.5 ? -1 : 1;
      for (let i = 0; i < 4; i++) {
        (s.afterimages ??= []).push({
          x: px + dir * i * 18 * this.SC,
          y: py,
          life: 0.45 - i * 0.06
        });
      }
      this.dashOffsetX = dir * 92 * this.SC;
      this.dashTimer = 0.5;
      s.fxBeams.push({
        x1: bx, y1: by + 24 * this.SC, x2: px, y2: this.H,
        color: b.config.beamColor, life: 0.42, width: 14
      });
      this.showToast(this.state.lang === 'ru' ? 'УКЛОНЕНИЕ!' : 'DODGED!', 'info');
    } else if (armed === 'defend') {
      audioEngine.block();
      s.blockShieldActive = false;
      s.blockShieldFlash = 0.22;
      s.fxBeams.push({
        x1: bx, y1: by + 24 * this.SC, x2: px, y2: py - 24 * this.SC,
        color: b.config.beamColor, life: 0.35, width: 14
      });
      s.fxRings.push({
        x: px, y: py, r: 10,
        maxR: 80 * this.SC, color: '#10B981', life: 0.4
      });
      this.shatterVoxel(px, py - 24 * this.SC, '#10B981', 14);
      this.showToast(this.state.lang === 'ru' ? 'БЛОК УСПЕШЕН!' : 'SHOT BLOCKED!', 'info');
    } else if (armed === 'counter' || armed === 'reflect') {
      audioEngine.dodge();
      audioEngine.counterBeam();
      const dir = Math.random() < 0.5 ? -1 : 1;
      const newX = Math.max(40, Math.min(this.W - 40, px + dir * 88 * this.SC));
      for (let i = 0; i < 4; i++) {
        (s.afterimages ??= []).push({
          x: px + dir * i * 18 * this.SC,
          y: py,
          life: 0.45 - i * 0.06
        });
      }
      this.dashOffsetX = dir * 88 * this.SC;
      this.dashTimer = 0.55;
      s.counterFlashTimer = 0.5;
      this.shake = 11;

      s.fxBeams.push({
        x1: bx, y1: by + 24 * this.SC, x2: px, y2: this.H,
        color: b.config.beamColor, life: 0.38, width: 12
      });
      const beamCol = armed === 'reflect' ? '#FF2E93' : '#FFB800';
      s.fxBeams.push({
        x1: newX, y1: py - 18 * this.SC, x2: bx, y2: by,
        color: beamCol, life: 0.55, width: 22
      });
      s.fxRings.push({
        x: bx, y: by, r: 10,
        maxR: 110 * this.SC, color: beamCol, life: 0.45
      });
      this.damageBoss(45, beamCol, armed === 'reflect' ? 'REFLECT BEAM!' : 'COUNTER BEAM!');
      this.showToast(
        armed === 'reflect'
          ? this.state.lang === 'ru' ? 'ОТРАЖЕНИЕ ЛУЧОМ!' : 'REFLECT BEAM!'
          : this.state.lang === 'ru' ? 'КОНТРАТАКА ЛУЧОМ!' : 'COUNTER BEAM!',
        'success'
      );
    }

    if (armed) {
      s.comboPoints += 14;
      s.decayTimer = 1;
      this.syncRank();
    }

    if (!s.boss || s.boss.phase === 'dying' || s.boss.phase === 'dead') return;

    b.armedDefense = null;
    b.attacksLeft = (b.attacksLeft ?? 1) - 1;
    b.totalAttacks = (b.totalAttacks ?? 0) + 1;
    if ((b.attacksLeft ?? 0) <= 0) {
      b.phase = 'exhausted';
      b.exhaustTimer = b.exhaustDuration ?? BOSS_EXHAUSTED_SEC;
      b.requiredAction = null as unknown as DefenseAction;
      b.requiredPrompt = '';
      this.showToast(
        `${b.config.name} ${this.state.lang === 'ru' ? 'ВЫДОХСЯ!' : 'EXHAUSTED!'}`,
        'info'
      );
    } else {
      this.queueNextBossAttack();
    }
  }

  private enterBossDying(b: ActiveBoss): void {
    b.phase = 'dying';
    b.deathTimer = BOSS_DEATH_ANIM_SEC;
    b.deathBoomAccum = 0;
    b.requiredAction = null as unknown as DefenseAction;
    b.requiredPrompt = '';
    b.armedDefense = null;
    this.state.blockShieldActive = false;
    audioEngine.explosion(true);
    this.showToast(`${b.config.name} CRITICAL FAILURE!`, 'success');
  }

  private damageBoss(amount: number, color = '#00E5FF', label = ''): void {
    const s = this.state;
    const b = s.boss;
    if (!b || b.phase === 'dying' || b.phase === 'intro' || b.phase === 'dead') return;
    const pacing = getBossPacingState(b.elapsed ?? 0);
    const dmg = amount * pacing.damageMultiplier;
    b.hp = Math.max(0, b.hp - dmg);
    b.damageDealt = (b.damageDealt ?? 0) + dmg;
    const bx = b.x ?? this.W / 2;
    const by = b.y ?? 60;
    this.shatterVoxel(bx + (Math.random() - 0.5) * 40, by + (Math.random() - 0.5) * 24, color, 10);
    this.addFloatText(
      bx + (Math.random() - 0.5) * 40,
      by - 10,
      label || `-${Math.round(dmg)}`,
      color,
      12
    );
    if (b.hp <= 0) this.enterBossDying(b);
  }

  private finishBossDeath(): void {
    const s = this.state;
    const b = s.boss;
    if (!b) return;
    const defeatedId = b.id;
    const cfgColor = b.config.color;
    const cfgName = b.config.name;
    this.defeatedBosses.add(defeatedId);
    audioEngine.explosion(true);
    this.setBossTrackState(null);
    const bx = b.x ?? this.W / 2;
    const by = b.y ?? 60;
    this.shatterVoxel(bx, by, '#FFFFFF', 24);
    this.shatterVoxel(bx, by, cfgColor, 36);
    if (defeatedId === 'sol' || defeatedId === 'opus') {
      audioEngine.error413();
      this.spawn413Burst(bx, by, 26, true);
    }
    s.fxRings.push({
      x: bx, y: by, r: 12,
      maxR: 280 * this.SC, color: cfgColor, life: 0.65
    });
    this.shake = 18;
    this.collectShards(45);
    s.boss = null;
    s.blockShieldActive = false;

    // TRUE 4M: flush buffered real tokens typed during the boss fight.
    if (s.gameMode === 'true4m' && this.pendingRealTokens > 0) {
      const buffered = this.pendingRealTokens;
      this.pendingRealTokens = 0;
      s.realTokens += buffered;
      this.addTokens(buffered);
    }

    if (defeatedId === 'subq') {
      this.maybeSaveCheckpoint();
      if (s.runMode === 'playing' && s.tokens < TARGET_TOKENS) {
        // 1.9M gate cleared — the run continues toward the 4M warp outro.
        this.showToast(`${cfgName} DESTROYED! FINAL PUSH TO 4M`, 'success');
        const pending = this.nextPendingBoss();
        if (pending) this.spawnBoss(pending);
        else this.spawnWave(s.wave + 1);
      } else if (s.runMode === 'playing') {
        this.triggerOutro();
      }
    } else {
      this.showToast(`${cfgName} DESTROYED!`, 'success');
      this.maybeSaveCheckpoint();
      if (s.runMode === 'playing' && !s.boss) {
        const pending = this.nextPendingBoss();
        if (pending) this.spawnBoss(pending);
        else this.spawnWave(s.wave + 1);
      }
    }
  }

  private spawn413Burst(x: number, y: number, count = 8, isFinal = false): void {
    const s = this.state;
    for (let i = 0; i < count; i++) {
      const text = ERROR_413_POOL[Math.floor(Math.random() * ERROR_413_POOL.length)];
      const isNumOnly = text === '413';
      const ang = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.55;
      const spd = (isFinal ? 120 + Math.random() * 230 : 75 + Math.random() * 145) * this.SC;
      const maxLife = isFinal ? 1.15 + Math.random() * 0.65 : 0.75 + Math.random() * 0.45;
      s.errorParticles.push({
        x: x + (Math.random() - 0.5) * 18 * this.SC,
        y: y + (Math.random() - 0.5) * 14 * this.SC,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - (isFinal ? 45 : 25) * this.SC,
        life: maxLife,
        maxLife,
        text,
        color: ERROR_413_COLORS[Math.floor(Math.random() * ERROR_413_COLORS.length)],
        size: Math.round((isNumOnly ? 15 + Math.random() * 12 : 10 + Math.random() * 4) * this.SC),
        rot: (Math.random() - 0.5) * 0.45,
        vRot: (Math.random() - 0.5) * 1.6
      });
    }
    if (isFinal) {
      s.errorBanners.push({
        text: 'HTTP 413 // TOO LARGE REQUEST',
        sub: '',
        t: 0,
        life: 1.65,
        color: '#ff3355',
        x,
        y,
        maxLife: 1.65
      });
    }
  }

  // =========================================================================
  // Warp outro (128K -> 4M)
  // =========================================================================

  triggerOutro(): void {
    const s = this.state;
    if (s.runMode === 'outro' || s.runMode === 'callsign' || s.runMode === 'cert') return;
    s.runMode = 'outro';
    s.tokens = TARGET_TOKENS;
    s.boss = null;
    s.invaders = [];
    s.bolts = [];
    s.shardDrops = [];
    s.blockShieldActive = false;
    this.dashOffsetX = 0;
    this.dashTimer = 0;
    this.boltMeta.clear();

    this.setBossTrackState(null);
    audioEngine.setOstDuck(true);
    audioEngine.playWarpOutroAudio();

    const warpStars = [];
    for (let i = 0; i < 54; i++) {
      warpStars.push({
        x: Math.random() * this.W,
        y: Math.random() * this.H,
        speed: 0.6 + Math.random() * 1.4,
        color: SUBQ_SHOT_COLORS[i % SUBQ_SHOT_COLORS.length],
        w: 1.2 + Math.random() * 1.8
      });
    }

    s.outro = {
      active: true,
      t: 0,
      stage: 0,
      duration: 4.45,
      startX: this.PX,
      startY: this.PY,
      targetX: this.W * 0.5,
      targetY: this.H * 0.72,
      currentTokens: 128_000,
      lastMilestoneIdx: 0,
      milestoneFlashTimer: 0.6,
      milestoneLabel: '128K LEGACY',
      milestoneColor: '#00E5FF',
      boomFired: false,
      gridScroll: 0,
      launchTrailTop: this.H * 0.72,
      flashAlpha: 0,
      warpStars
    };
  }

  triggerVictory(): void {
    const s = this.state;
    audioEngine.stopWarpOutroAudio();
    audioEngine.setOstDuck(false);
    s.outro = null;
    s.runMode = 'callsign';
    s.tokens = TARGET_TOKENS;
    s.victoryT = s.runTime;
    this.setBossTrackState(null);
    this.clearSavedCheckpoint();
    this.updateHUD();
    this.cfg.onVictory();
  }

  triggerGameOver(): void {
    const s = this.state;
    if (s.runMode === 'gameover') return;
    this.maybeSaveCheckpoint(); // capture final state while still 'playing'
    s.runMode = 'gameover';
    this.setBossTrackState(null);
    this.cfg.onGameOver();
  }

  // =========================================================================
  // Debug hooks
  // =========================================================================

  jumpToBoss(bossId: BossId): void {
    const s = this.state;
    if (s.runMode !== 'playing') this.launch();
    if (bossId === 'sol') {
      s.tokens = MILESTONE_SOL;
      this.defeatedBosses.clear();
    } else if (bossId === 'opus') {
      s.tokens = MILESTONE_OPUS;
      this.defeatedBosses = new Set(['sol']);
    } else {
      s.tokens = MILESTONE_SUBQ;
      this.defeatedBosses = new Set(['sol', 'opus']);
    }
    if (s.gameMode === 'true4m') s.realTokens = Math.max(s.realTokens, s.tokens);
    this.spawnBoss(bossId);
  }

  setTokens(n: number): void {
    const s = this.state;
    s.tokens = Math.max(0, Math.floor(n));
    if (s.gameMode === 'true4m') s.realTokens = Math.max(s.realTokens, s.tokens);
    if (
      s.tokens >= TARGET_TOKENS &&
      this.defeatedBosses.has('subq') &&
      s.runMode === 'playing'
    ) {
      this.triggerOutro();
    }
  }

  fastForwardBossTimer(sec: number): void {
    const b = this.state.boss;
    if (b) b.elapsed = Math.max(0, (b.elapsed ?? 0) + sec);
  }

  getCanvasStats(): {
    width: number;
    height: number;
    dpr: number;
    scale: number;
    playerX: number;
    playerY: number;
    dangerY: number;
    renderedInvaders: number;
    renderedBoss: number;
    invaderMinX: number | null;
    invaderMaxX: number | null;
    invaderMinY: number | null;
    invaderMaxY: number | null;
    invaderCenterX: number | null;
  } {
    const alive = this.state.invaders.filter((i) => i.alive);
    const minX = alive.length ? Math.min(...alive.map((i) => i.x)) : null;
    const maxX = alive.length ? Math.max(...alive.map((i) => i.x)) : null;
    return {
      width: this.W,
      height: this.H,
      dpr: this.state.dpr ?? 1,
      scale: this.SC,
      playerX: this.PX,
      playerY: this.PY,
      dangerY: this.DY,
      renderedInvaders: this.lastRenderedInvaders,
      renderedBoss: this.lastRenderedBoss,
      invaderMinX: minX,
      invaderMaxX: maxX,
      invaderMinY: alive.length ? Math.min(...alive.map((i) => i.y)) : null,
      invaderMaxY: alive.length ? Math.max(...alive.map((i) => i.y)) : null,
      invaderCenterX: minX !== null && maxX !== null ? (minX + maxX) / 2 : null
    };
  }

  /** Snapshot for window.__SUBQ_DEBUG__.getState() */
  getStateSnapshot(): Record<string, unknown> {
    const s = this.state;
    const q = this.snapQueue?.stats() ?? null;
    return {
      runMode: s.runMode,
      mode: s.runMode,
      gameMode: s.gameMode,
      theme: s.theme,
      lang: s.lang,
      keyboardMode: s.keyboardMode,
      nickname: s.nickname,
      hasKey: s.hasApiKey,
      hasApiKey: s.hasApiKey,
      subqLive: s.subqLive,
      tokens: s.tokens,
      realTokens: s.realTokens,
      pendingRealTokens: this.pendingRealTokens,
      comboPoints: s.comboPoints,
      rankIdx: s.rankIdx,
      peakRankIdx: s.peakRankIdx,
      hp: s.hp,
      maxHp: s.maxHp,
      wave: s.wave,
      runTime: s.runTime,
      speedScale: s.speedScale,
      invadersCount: s.invaders.filter((i) => i.alive).length,
      invadersTotal: s.invaders.length,
      boss: s.boss
        ? {
            id: s.boss.id,
            hp: s.boss.hp,
            maxHp: s.boss.maxHp,
            phase: s.boss.phase,
            elapsed: s.boss.elapsed,
            requiredAction: s.boss.requiredAction,
            requiredPrompt: s.boss.requiredPrompt,
            armedDefense: s.boss.armedDefense,
            phaseLabel: s.boss.phaseLabel,
            attacksLeft: s.boss.attacksLeft,
            x: s.boss.x,
            y: s.boss.y,
            targetY: s.boss.targetY
          }
        : null,
      bossesDefeated: [...this.defeatedBosses],
      bolts: s.bolts.length,
      particles: s.particles.length,
      shards: s.shards,
      drones: s.drones,
      railLevel: s.railLevel,
      energyShield: s.energyShield,
      overdriveCount: s.overdriveCount,
      wordCount: s.wordCount,
      typedWords: s.typedWords.slice(-50),
      combatLog: s.combatLog.slice(-50),
      snapStats: q,
      snapRequests: s.snapRequests,
      snapInputTokens: s.snapInputTokens,
      snapNoul: s.snapNoul,
      snapQuality: s.snapQuality,
      snapBoostT: s.snapBoostT,
      snapSpamWarnT: s.snapSpamWarnT,
      savantResult: s.savantResult,
      checkpoint: s.checkpoint,
      hasCheckpoint: this.hasCheckpoint(),
      snapEnabled: s.snapEnabled === true,
      totalDuplicatedWords: s.totalDuplicatedWords ?? 0,
      waveWordBufferLen: (s.waveWordBuffer ?? []).length,
      harnessPending: !!s.harnessPending,
      activeBossTrack: s.activeBossTrack ?? null,
      canvas: this.getCanvasStats(),
      outro: s.outro ? { t: s.outro.t, stage: s.outro.stage } : null
    };
  }

  /** Savant payload builder (used by main.ts on victory). */
  buildBlackBoxPayload(): BlackBoxPayload {
    const s = this.state;
    return {
      mode: s.gameMode,
      runMode: s.runMode,
      nickname: s.nickname,
      callsign: s.nickname,
      runTime: s.runTime,
      tokens: s.tokens,
      realTokens: s.realTokens,
      wave: s.wave,
      bossesDefeated: [...this.defeatedBosses],
      peakRank: RANKS[s.peakRankIdx]?.code ?? 'D',
      hp: s.hp,
      drones: s.drones,
      railLevel: s.railLevel,
      shards: s.shards,
      typedWords: [...s.typedWords],
      typedWordsSample: [...s.typedWordsSample],
      combatLog: [...s.combatLog],
      wordCount: s.wordCount,
      snapRequests: s.snapRequests,
      snapInputTokens: s.snapInputTokens,
      snapNoul: s.snapNoul,
      snapQuality: s.snapQuality
    };
  }

  setSavantResult(v: GameState['savantResult']): void {
    this.state.savantResult = v;
  }

  getPeakRankCode(): string {
    return RANKS[this.state.peakRankIdx]?.code ?? 'D';
  }

  getRunTime(): number {
    return this.state.runTime;
  }

  getGameMode(): GameMode {
    return this.state.gameMode;
  }

  getRunMode(): string {
    return this.state.runMode;
  }

  /** Harness loop stats for __SUBQ_DEBUG__.getHarnessStats(). */
  getHarnessStats(): {
    harnessWavesCompleted: number;
    totalDuplicatedWords: number;
    waveWordBufferLen: number;
    lastDirective: HarnessDirective | null;
    harnessPending: boolean;
  } {
    const s = this.state;
    return {
      harnessWavesCompleted: this.harnessWavesCompleted,
      totalDuplicatedWords: s.totalDuplicatedWords ?? 0,
      waveWordBufferLen: (s.waveWordBuffer ?? []).length,
      lastDirective: s.lastHarnessDirective ?? null,
      harnessPending: !!s.harnessPending
    };
  }

  /** Active OST track: 'waves' | 'sol' | 'opus' | 'subq'. */
  getAudioTrack(): string {
    return audioEngine.getActiveTrack();
  }

  /** E2E helper: mark every current invader dead -> Harness wave clear. */
  clearWave(): void {
    const s = this.state;
    for (const inv of s.invaders) inv.alive = false;
  }

  /** E2E helper: respawn the current wave with a Harness directive. */
  debugSpawnDirective(
    specialWords: string[],
    formation: HarnessDirective['formation'] = 'phalanx'
  ): void {
    const s = this.state;
    if (s.runMode !== 'playing') return;
    const directive: HarnessDirective = {
      taunt: 'DEBUG DIRECTIVE',
      formation,
      specialWords,
      speedBonus: 1,
      source: 'harness-sim',
      model: 'debug',
      inputTokens: 0,
      outputTokens: 0,
      latencyMs: 0,
      waveNumber: s.wave
    };
    s.invaders = [];
    this.spawnWave(s.wave, directive);
  }

  // =========================================================================
  // Elemental effects
  // =========================================================================

  /**
   * Elemental special-word effect. Counts EVERY invader killed by the
   * effect (the word enemy itself via `preKilled` + chain/AoE kills) as
   * totalKills K, then runs computeMultiKillDuplication: the typed special
   * word is duplicated K times into the wave transcript + typedWords,
   * real tokens grow by K * countRealTokens(word), and K MultiKillToken
   * chips fly to the top context bar.
   */
  private triggerElementalEffect(
    wordObj: WordEntry,
    cx: number,
    cy: number,
    lenScale: number,
    typedWord = '',
    preKilled = 0
  ): void {
    const s = this.state;
    const fx = wordObj.fx;
    const alive = s.invaders.filter((i) => i.alive);
    const killsBefore = this.waveKills;

    if (fx === 'lightning') {
      audioEngine.lightning();
      this.pushScreenFlash('#00E5FF', 0.16, 0.28);
      const bounces = Math.min(7, 2 + Math.floor(lenScale * 0.55));
      let cur = { x: cx, y: cy };
      const hitSet = new Set<Invader>();
      for (let b = 0; b < bounces; b++) {
        let best: Invader | null = null;
        let bestD = Infinity;
        for (const inv of alive) {
          if (!inv.alive || hitSet.has(inv) || inv.wordObj) continue;
          const d = Math.hypot(inv.x - cur.x, inv.y - cur.y);
          if (d < bestD && d < 220 * this.SC) {
            bestD = d;
            best = inv;
          }
        }
        if (!best) break;
        hitSet.add(best);
        // Jagged multi-point segment for the fractal renderer.
        const pts = [{ x: cur.x, y: cur.y }];
        const segs = 3 + Math.floor(Math.random() * 3);
        for (let k = 1; k < segs; k++) {
          const f = k / segs;
          const jx = (Math.random() - 0.5) * 46 * this.SC;
          const jy = (Math.random() - 0.5) * 46 * this.SC;
          pts.push({
            x: cur.x + (best.x - cur.x) * f + jx,
            y: cur.y + (best.y - cur.y) * f + jy
          });
        }
        pts.push({ x: best.x, y: best.y });
        s.fxLightning.push({
          points: pts,
          life: 0.35,
          maxLife: 0.35,
          color: '#00E5FF'
        });
        this.destroyInvader(best, 1.3);
        cur = best;
      }
    } else if (fx === 'explosion') {
      audioEngine.explosion(true);
      this.pushScreenFlash('#FF2E93', 0.22, 0.3);
      this.pushScreenFlash('#FFB800', 0.12, 0.22);
      const radius = (65 + lenScale * 14) * this.SC;
      s.fxRings.push({ x: cx, y: cy, r: 8, maxR: radius, color: '#FFB800', life: 0.45 });
      this.shake = Math.max(this.shake, 12);
      this.shatterVoxel(cx, cy, '#FFB800', 14);
      this.shatterVoxel(cx, cy, '#FF2E93', 14);
      alive.forEach((inv) => {
        if (!inv.wordObj && Math.hypot(inv.x - cx, inv.y - cy) <= radius) {
          this.destroyInvader(inv, 1.35);
        }
      });
    } else if (fx === 'cryo') {
      audioEngine.cryo();
      const cryoLen = Math.min(6, 2.2 + lenScale * 0.35);
      for (const inv of alive) {
        if (inv.alive) inv.freezeT = cryoLen;
      }
      s.cryoTimer = cryoLen;
      const radius = (70 + lenScale * 11) * this.SC;
      s.fxRings.push({ x: cx, y: cy, r: 6, maxR: radius, color: '#38BDF8', life: 0.5 });
      // Shatter into drifting ice shards.
      (s.iceShards ??= []).length = 0;
      for (let i = 0; i < 16; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 50 + Math.random() * 130;
        s.iceShards.push({
          x: cx + (Math.random() - 0.5) * 40 * this.SC,
          y: cy + (Math.random() - 0.5) * 30 * this.SC,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd - 30,
          size: (3 + Math.random() * 5) * this.SC,
          rot: Math.random() * Math.PI,
          life: 0.9 + Math.random() * 0.5,
          maxLife: 1.3
        });
      }
      alive.forEach((inv) => {
        if (!inv.wordObj && Math.hypot(inv.x - cx, inv.y - cy) <= radius) {
          this.destroyInvader(inv, 1.2);
        }
      });
      this.showToast(`CRYO FREEZE // ${cryoLen.toFixed(1)}s`, 'info');
    } else if (fx === 'beam') {
      audioEngine.beam();
      this.pushScreenFlash('#7C5CFF', 0.16, 0.26);
      this.pushScreenFlash('#FFB800', 0.1, 0.2);
      this.shake = Math.max(this.shake, 11);
      s.fxBeams.push({
        x1: 0, y1: cy, x2: this.W, y2: cy,
        color: wordObj.color, life: 0.4, width: 11
      });
      if (lenScale >= 8) {
        // Long words fire a cross-beam as well.
        s.fxBeams.push({
          x1: cx, y1: 0, x2: cx, y2: this.DY,
          color: '#FFB800', life: 0.45, width: 11
        });
      }
      alive.forEach((inv) => {
        if (inv.wordObj) return;
        const inRow = Math.abs(inv.y - cy) < 28 * this.SC;
        const inCol = lenScale >= 8 && Math.abs(inv.x - cx) < 32 * this.SC;
        if (inRow || inCol) this.destroyInvader(inv, 1.5);
      });
    } else if (fx === 'vortex') {
      audioEngine.vortex();
      const radius = (90 + lenScale * 15) * this.SC;
      (s.vortexSwirls ??= []).push({
        x: cx, y: cy, radius, life: 0.85, maxLife: 0.85,
        color: wordObj.color || '#A855F7', angle: Math.random() * Math.PI * 2
      });
      s.fxRings.push({ x: cx, y: cy, r: radius, maxR: 6, color: '#A855F7', life: 0.45 });
      // Implode with sparks: everything in radius collapses into the core.
      alive.forEach((inv) => {
        if (!inv.wordObj && Math.hypot(inv.x - cx, inv.y - cy) <= radius) {
          this.shatterVoxel(cx, cy, '#A855F7', 6);
          this.destroyInvader(inv, 1.4);
        }
      });
      this.shake = Math.max(this.shake, 8);
    }

    // ---- Multi-kill spec-word duplication ----
    const totalKills = preKilled + (this.waveKills - killsBefore);
    const typed = (typedWord || wordObj.en || '').trim();
    if (totalKills > 0 && typed) {
      const dup = computeMultiKillDuplication(typed, totalKills);
      (s.waveWordBuffer ??= []).push(...dup.duplicatedWords);
      this.waveDuplicatedWords.push(...dup.duplicatedWords);
      s.totalDuplicatedWords = (s.totalDuplicatedWords ?? 0) + dup.duplicatedWords.length;
      s.realTokens += dup.addedRealTokens;
      if (s.gameMode === 'true4m') this.addTokens(dup.addedRealTokens);
      for (const w of dup.duplicatedWords) {
        if (s.typedWords.length < 400) s.typedWords.push(w);
        if (s.typedWordsSample.length < 400) s.typedWordsSample.push(w);
      }
      audioEngine.multiKill(totalKills);

      const label = `${typed.toUpperCase().slice(0, 12)} ×${totalKills}`;
      const chips = Math.min(totalKills, 12);
      for (let i = 0; i < chips; i++) {
        (s.multiKillTokens ??= []).push({
          x: this.PX + (Math.random() - 0.5) * 36 * this.SC,
          y: this.PY - (24 + Math.random() * 34) * this.SC,
          tx: this.W * 0.3 + (Math.random() - 0.5) * 70,
          ty: 46,
          label,
          color: wordObj.color || '#FFB800',
          t: Math.random() * 0.15,
          speed: 560 + Math.random() * 320
        });
      }
      if ((s.multiKillTokens?.length ?? 0) > 26) {
        s.multiKillTokens!.splice(0, s.multiKillTokens!.length - 26);
      }
      this.showToast(
        `${typed.toUpperCase()} ×${totalKills} DUPES (+${dup.addedRealTokens} TOK)`,
        'success'
      );
    }
  }

  // =========================================================================
  // Bolts (curving homing projectiles)
  // =========================================================================

  private launchBoltCore(
    tx: number,
    ty: number,
    color: string,
    damage: number,
    piercing: boolean,
    sideBias: number,
    target: Invader | 'boss' | null,
    critLabel = '',
    combatWord = ''
  ): void {
    const s = this.state;
    const side = sideBias || (Math.random() < 0.5 ? -1 : 1);
    const sx = this.PX + side * 14 * this.SC;
    const sy = this.PY - 12 * this.SC;
    const cx = (sx + tx) / 2 + side * (55 + Math.random() * 55) * this.SC;
    const cy = (sy + ty) / 2;
    const id = this.nextBoltId++;
    s.bolts.push({
      id,
      x: sx,
      y: sy,
      tx,
      ty,
      cx,
      cy,
      t: 0,
      speed: 3.2 + s.railLevel * 0.25,
      color,
      damage,
      targetId: target && target !== 'boss' ? target.id : -1,
      isPlayerBolt: true,
      curveDir: side < 0 ? -1 : 1,
      alive: true,
      trail: []
    });
    this.boltMeta.set(id, { piercing, critLabel, target, combatWord });
  }

  private launchBoltInvader(
    inv: Invader,
    color: string,
    dmgMult: number,
    piercing: boolean,
    sideBias?: number,
    combatWord = ''
  ): void {
    this.launchBoltCore(inv.x, inv.y, color, dmgMult, piercing, sideBias ?? 0, inv, '', combatWord);
  }

  private launchBoltToBoss(
    targetPos: { x: number; y: number },
    color: string,
    damage: number,
    critLabel = ''
  ): void {
    this.launchBoltCore(targetPos.x, targetPos.y, color, damage, false, 0, 'boss', critLabel);
  }

  private updateBolts(dt: number): void {
    const s = this.state;
    const aliveInv = s.invaders.filter((i) => i.alive);
    for (let i = s.bolts.length - 1; i >= 0; i--) {
      const b = s.bolts[i];
      b.t += dt * b.speed;
      const u = Math.min(1, b.t);
      const invU = 1 - u;
      const bx = invU * invU * b.x + 2 * invU * u * b.cx + u * u * b.tx;
      const by = invU * invU * b.y + 2 * invU * u * b.cy + u * u * b.ty;
      b.trail.push({ x: bx, y: by });
      if (b.trail.length > 10) b.trail.shift();

      const meta = this.boltMeta.get(b.id);

      // Bolt retargeting: if the target died mid-flight, retarget to the
      // nearest alive regular invader (or let it fizzle at the endpoint).
      if (meta && meta.target && meta.target !== 'boss') {
        const tgt = meta.target;
        if (!tgt.alive) {
          let best: Invader | null = null;
          let bestD = Infinity;
          for (const inv of aliveInv) {
            if (inv.wordObj) continue;
            const d = Math.hypot(inv.x - b.tx, inv.y - b.ty);
            if (d < bestD) {
              bestD = d;
              best = inv;
            }
          }
          if (best) {
            meta.target = best;
            b.targetId = best.id;
            b.tx = best.x;
            b.ty = best.y;
          } else {
            meta.target = null;
          }
        } else {
          // Homing: gently track the live target position.
          b.tx = tgt.x;
          b.ty = tgt.y;
        }
      }

      if (meta?.piercing) {
        for (const inv of aliveInv) {
          if (
            !inv.wordObj &&
            meta.target !== inv &&
            Math.hypot(inv.x - bx, inv.y - by) < 22 * this.SC
          ) {
            this.destroyInvader(inv, b.damage);
          }
        }
      }

      if (b.t >= 1) {
        const tgt = meta?.target ?? null;
        if (tgt === 'boss' && s.boss) {
          this.damageBoss(b.damage, b.color, meta?.critLabel ?? '');
          audioEngine.hit();
        } else if (tgt && tgt !== 'boss' && tgt.alive) {
          const wObj = tgt.wordObj;
          if (wObj && !meta?.piercing) {
            audioEngine.deflect();
            this.addFloatText(tgt.x, tgt.y - 12, 'SHIELD!', wObj.color, 9);
          } else {
            this.destroyInvader(tgt, b.damage);
            if (wObj) {
              const label = (s.lang === 'ru' ? wObj.ru : wObj.en).length;
              this.triggerElementalEffect(
                wObj, tgt.x, tgt.y, label,
                meta?.combatWord || this.lastCombatWord, 1
              );
            }
          }
        }
        b.alive = false;
        this.boltMeta.delete(b.id);
        s.bolts.splice(i, 1);
      }
    }
  }

  private updateShards(dt: number): void {
    const s = this.state;
    for (let i = s.shardDrops.length - 1; i >= 0; i--) {
      const sh = s.shardDrops[i];
      const dx = this.PX - sh.x;
      const dy = this.PY - sh.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 18) {
        this.collectShards(sh.value);
        s.shardDrops.splice(i, 1);
      } else {
        sh.x += (dx / dist) * 260 * dt;
        sh.y += (dy / dist) * 260 * dt;
      }
    }
  }

  private updateParticlesFx(dt: number): void {
    const s = this.state;
    for (let i = s.particles.length - 1; i >= 0; i--) {
      const p = s.particles[i];
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += (p.gravity || 140) * dt;
      p.life -= dt;
      if (p.life <= 0) s.particles.splice(i, 1);
    }
    for (let i = s.fxRings.length - 1; i >= 0; i--) {
      const r = s.fxRings[i];
      r.r += (r.maxR - r.r) * Math.min(1, dt * 10);
      r.life -= dt;
      if (r.life <= 0) s.fxRings.splice(i, 1);
    }
    for (let i = s.fxBeams.length - 1; i >= 0; i--) {
      s.fxBeams[i].life -= dt;
      if (s.fxBeams[i].life <= 0) s.fxBeams.splice(i, 1);
    }
    for (let i = s.fxLightning.length - 1; i >= 0; i--) {
      s.fxLightning[i].life -= dt;
      if (s.fxLightning[i].life <= 0) s.fxLightning.splice(i, 1);
    }
    for (let i = s.floatTexts.length - 1; i >= 0; i--) {
      const f = s.floatTexts[i];
      f.y += (f.vy ?? -38) * dt;
      f.life -= dt * 1.35;
      if (f.life <= 0) s.floatTexts.splice(i, 1);
    }
    for (let i = s.errorParticles.length - 1; i >= 0; i--) {
      const ep = s.errorParticles[i];
      ep.x += ep.vx * dt;
      ep.y += ep.vy * dt;
      ep.vx *= Math.pow(0.32, dt);
      ep.vy = ep.vy * Math.pow(0.38, dt) + 85 * this.SC * dt;
      if (ep.rot !== undefined && ep.vRot !== undefined) ep.rot += ep.vRot * dt;
      ep.life -= dt;
      if (ep.life <= 0) s.errorParticles.splice(i, 1);
    }
    for (let i = s.errorBanners.length - 1; i >= 0; i--) {
      const eb = s.errorBanners[i];
      if (eb.y !== undefined) eb.y -= 18 * dt;
      eb.life -= dt;
      if (eb.life <= 0) s.errorBanners.splice(i, 1);
    }
    for (let i = (s.screenFlashes ?? []).length - 1; i >= 0; i--) {
      const f = s.screenFlashes![i];
      f.life -= dt;
      if (f.life <= 0) s.screenFlashes!.splice(i, 1);
    }
    for (let i = (s.muzzleFlashes ?? []).length - 1; i >= 0; i--) {
      const m = s.muzzleFlashes![i];
      m.life -= dt;
      if (m.life <= 0) s.muzzleFlashes!.splice(i, 1);
    }
    for (let i = (s.vortexSwirls ?? []).length - 1; i >= 0; i--) {
      const v = s.vortexSwirls![i];
      v.life -= dt;
      v.angle += dt * 5.5;
      if (v.life <= 0) s.vortexSwirls!.splice(i, 1);
    }
    for (let i = (s.iceShards ?? []).length - 1; i >= 0; i--) {
      const sh = s.iceShards![i];
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.vy += 160 * dt;
      sh.vx *= Math.pow(0.6, dt);
      sh.rot += dt * 4;
      sh.life -= dt;
      if (sh.life <= 0) s.iceShards!.splice(i, 1);
    }
    for (let i = (s.multiKillTokens ?? []).length - 1; i >= 0; i--) {
      const m = s.multiKillTokens![i];
      const dx = m.tx - m.x;
      const dy = m.ty - m.y;
      const d = Math.hypot(dx, dy);
      if (d < 8) {
        s.multiKillTokens!.splice(i, 1);
        continue;
      }
      const stepLen = Math.min(d, m.speed * dt);
      m.x += (dx / d) * stepLen;
      m.y += (dy / d) * stepLen;
      m.t = Math.min(1, m.t + dt * 1.6);
    }
  }

  // =========================================================================
  // Resize / viewport
  // =========================================================================

  private bindResize(): void {
    window.addEventListener('resize', this.syncVisualViewport);
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', this.syncVisualViewport);
      window.visualViewport.addEventListener('scroll', this.syncVisualViewport);
    }
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resizeCanvas());
      this.resizeObserver.observe(this.cfg.playfield);
    }
  }

  private syncVisualViewport = (): void => {
    const vv = window.visualViewport;
    if (vv) {
      this.cfg.appShell.style.setProperty('--vv-height', `${Math.round(vv.height)}px`);
      this.cfg.appShell.style.setProperty('--vv-top', `${Math.round(vv.offsetTop)}px`);
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    } else {
      this.cfg.appShell.style.setProperty('--vv-height', `${window.innerHeight}px`);
      this.cfg.appShell.style.setProperty('--vv-top', '0px');
    }
    this.resizeCanvas();
  };

  private resizeCanvas(): void {
    const s = this.state;
    const rect = this.cfg.playfield.getBoundingClientRect();
    const prevW = this.W;
    const prevH = this.H;
    const newW = Math.max(240, rect.width);
    const newH = Math.max(110, rect.height);

    s.dpr = Math.min(window.devicePixelRatio || 1, 2);
    s.width = newW;
    s.height = newH;
    const canvas = this.cfg.canvas;
    canvas.width = Math.floor(newW * s.dpr);
    canvas.height = Math.floor(newH * s.dpr);
    if (this.ctx) this.ctx.setTransform(s.dpr, 0, 0, s.dpr, 0, 0);

    s.scale = Math.max(0.42, Math.min(1.15, Math.min(newW / 660, newH / 440)));
    s.playerY = newH - Math.max(22, newH * 0.11);
    s.dangerY = s.playerY - Math.max(20, newH * 0.09);
    s.speedScale = s.scale;

    if (prevW > 0 && prevH > 0 && (Math.abs(prevW - newW) > 1 || Math.abs(prevH - newH) > 1)) {
      const rx = newW / prevW;
      const ry = newH / prevH;
      const topPad = Math.max(24, newH * 0.09);
      s.invaders.forEach((inv) => {
        inv.x = Math.max(24, Math.min(newW - 24, inv.x * rx));
        inv.y = Math.max(topPad, Math.min(s.dangerY! - 12, inv.y * ry));
      });
      if (s.boss) {
        s.boss.x = newW / 2;
        s.boss.targetY = Math.max(58, Math.min((s.dangerY ?? newH) - 76, newH * 0.28));
        if (s.boss.phase !== 'intro') s.boss.y = s.boss.targetY;
      }
    }
  }

  // =========================================================================
  // Main loop
  // =========================================================================

  private loop = (ts: number): void => {
    if (this.destroyed) return;
    const dt = Math.min(0.05, (ts - this.lastTs) / 1000);
    this.lastTs = ts;
    this.update(dt);
    this.render();
    this.rafId = requestAnimationFrame(this.loop);
  };

  private update(dt: number): void {
    const s = this.state;
    s.time = (s.time ?? 0) + dt;

    // ---- Warp outro ----
    if (s.runMode === 'outro' && s.outro) {
      const o = s.outro;
      o.t += dt;
      if ((o.milestoneFlashTimer ?? 0) > 0) o.milestoneFlashTimer = (o.milestoneFlashTimer ?? 0) - dt;

      if (o.t < 0.55) {
        const k = 1 - Math.pow(1 - o.t / 0.55, 3);
        const sx = o.startX ?? this.PX;
        const sy = o.startY ?? this.PY;
        const tx = o.targetX ?? this.W * 0.5;
        const ty = o.targetY ?? this.H * 0.72;
        s.playerX = sx + (tx - sx) * k;
        s.playerY = sy + (ty - sy) * k;
        this.shake = 0.8 * k;
        o.gridScroll = (o.gridScroll ?? 0) + 110 * dt;
      } else if (o.t < 3.45) {
        const p = (o.t - 0.55) / 2.9;
        s.playerX = o.targetX ?? this.W * 0.5;
        s.playerY = o.targetY ?? this.H * 0.72;
        o.currentTokens = 128_000 + Math.pow(p, 2.35) * (TARGET_TOKENS - 128_000);
        this.shake = 1.5 + Math.pow(p, 1.8) * 13.5;
        o.gridScroll = (o.gridScroll ?? 0) + (160 + Math.pow(p, 2.2) * 2800) * dt;

        for (let i = (o.lastMilestoneIdx ?? 0) + 1; i < OUTRO_MILESTONES.length; i++) {
          if ((o.currentTokens ?? 0) >= OUTRO_MILESTONES[i].tokens) {
            o.lastMilestoneIdx = i;
            o.milestoneLabel = OUTRO_MILESTONES[i].label;
            o.milestoneColor = OUTRO_MILESTONES[i].color;
            o.milestoneFlashTimer = 0.75;
            s.fxRings.push({
              x: this.PX, y: this.PY, r: 12,
              maxR: (140 + i * 32) * this.SC,
              color: OUTRO_MILESTONES[i].color, life: 0.45
            });
          }
        }

        if (Math.random() < 0.45 + p * 0.5) {
          s.particles.push({
            x: this.PX + (Math.random() - 0.5) * 18 * this.SC,
            y: this.PY + 18 * this.SC,
            vx: (Math.random() - 0.5) * 60,
            vy: 260 + p * 680,
            life: 0.38,
            maxLife: 0.38,
            size: (2.5 + p * 3) * this.SC,
            color: SUBQ_SHOT_COLORS[Math.floor(Math.random() * 4)],
            gravity: 0,
            shape: 'circle'
          });
        }
      } else {
        if (!o.boomFired) {
          o.boomFired = true;
          o.currentTokens = TARGET_TOKENS;
          o.milestoneLabel = '4M SINGULARITY';
          o.milestoneColor = '#FF2E93';
          o.milestoneFlashTimer = 0.8;
          this.shake = 18;
          s.fxRings.push({
            x: this.PX, y: this.PY, r: 10,
            maxR: Math.max(this.W, this.H) * 0.75,
            color: '#00E5FF', life: 0.55
          });
          s.fxRings.push({
            x: this.PX, y: this.PY, r: 6,
            maxR: Math.max(this.W, this.H) * 0.55,
            color: '#FF2E93', life: 0.45
          });
        }
        o.gridScroll = (o.gridScroll ?? 0) + 3200 * dt;
        if (o.t < 3.57) {
          const dipP = (o.t - 3.45) / 0.12;
          s.playerY = (o.targetY ?? this.H * 0.72) + Math.sin(dipP * Math.PI) * 14 * this.SC;
          o.launchTrailTop = s.playerY;
        } else {
          s.playerY = (s.playerY ?? 0) - 3100 * dt;
          o.launchTrailTop = Math.min(o.launchTrailTop ?? this.H, s.playerY ?? 0);
          this.shake = Math.max(0, this.shake - dt * 28);
          for (let k = 0; k < 3; k++) {
            s.particles.push({
              x: this.PX + (Math.random() - 0.5) * 26 * this.SC,
              y: Math.max(0, (s.playerY ?? 0) + 24 * this.SC),
              vx: (Math.random() - 0.5) * 120,
              vy: 420 + Math.random() * 420,
              life: 0.45,
              maxLife: 0.45,
              size: 3.5 * this.SC,
              color: SUBQ_SHOT_COLORS[k % 4],
              gravity: 0,
              shape: 'circle'
            });
          }
        }
        if (o.t >= 4.1) {
          o.flashAlpha = Math.min(1, (o.t - 4.1) / 0.22);
        }
      }

      const pStar = Math.max(0, Math.min(1, (o.t - 0.55) / 2.9));
      const starVel = 180 + Math.pow(pStar, 2.2) * 2400;
      for (const st of o.warpStars ?? []) {
        st.y += starVel * st.speed * dt;
        if (st.y > this.H + 60) {
          st.y = -40;
          st.x = Math.random() * this.W;
        }
      }

      this.updateParticlesFx(dt);
      if (o.t >= (o.duration ?? 4.45)) this.triggerVictory();
      return;
    }

    // ---- Ambient player movement (all non-outro modes) ----
    const basePlayerX =
      this.W * 0.5 +
      (s.runMode === 'prestart'
        ? 0
        : Math.sin(this.TM * 0.85) * Math.min(72 * this.SC, this.W * 0.12));
    if (this.dashTimer > 0) {
      this.dashTimer -= dt;
      this.dashOffsetX *= Math.pow(0.05, dt);
    } else {
      this.dashOffsetX = 0;
    }
    s.playerX = Math.max(32, Math.min(this.W - 32, basePlayerX + this.dashOffsetX));

    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 32);
    if ((s.blockShieldFlash ?? 0) > 0) s.blockShieldFlash = (s.blockShieldFlash ?? 0) - dt;
    if ((s.counterFlashTimer ?? 0) > 0) s.counterFlashTimer = (s.counterFlashTimer ?? 0) - dt;
    if ((s.snapBoostT ?? 0) > 0) {
      s.snapBoostT = Math.max(0, (s.snapBoostT ?? 0) - dt);
      if (s.snapBoostT === 0) this.updateSnapStatus();
    }
    if ((s.snapSpamWarnT ?? 0) > 0) {
      s.snapSpamWarnT = Math.max(0, (s.snapSpamWarnT ?? 0) - dt);
      if (s.snapSpamWarnT === 0) this.updateSnapStatus();
    }
    for (let i = (s.afterimages ?? []).length - 1; i >= 0; i--) {
      const ai = s.afterimages![i];
      ai.life -= dt;
      if (ai.life <= 0) s.afterimages!.splice(i, 1);
    }

    if (s.runMode !== 'playing') {
      this.updateSnapStatus();
      return;
    }

    s.runTime += dt;
    if (this.invulnTimer > 0) this.invulnTimer -= dt;
    if ((s.cryoTimer ?? 0) > 0) s.cryoTimer = (s.cryoTimer ?? 0) - dt;

    // Poll Snap judge results (non-blocking)
    this.applySnapResult();

    // Combo decay (paused during boss intro & death)
    const pauseDecay = s.boss && (s.boss.phase === 'intro' || s.boss.phase === 'dying');
    if (this.freezeDecayTimer > 0) {
      this.freezeDecayTimer -= dt;
    } else if (!pauseDecay && s.comboPoints > 0) {
      const decaySpeed = this.isTouchDevice ? 0.14 : 0.19;
      s.decayTimer = (s.decayTimer ?? 1) - dt * decaySpeed;
      if ((s.decayTimer ?? 0) <= 0) {
        s.decayTimer = 1;
        const drop = Math.max(0, s.rankIdx - 1);
        s.comboPoints = RANKS[drop].threshold;
        this.syncRank();
      }
    }

    // ---- Boss update ----
    if (s.boss) {
      const b = s.boss;

      if (b.phase === 'intro') {
        b.introTimer = (b.introTimer ?? BOSS_INTRO_SEC) - dt;
        const prog = 1 - Math.max(0, (b.introTimer ?? 0) / (b.introDuration ?? BOSS_INTRO_SEC));
        const eased = 1 - Math.pow(1 - prog, 3);
        b.y = -90 + ((b.targetY ?? 60) + 90) * eased;
        b.x = this.W / 2;
        if ((b.introTimer ?? 0) <= 0) {
          b.y = b.targetY ?? 60;
          this.queueNextBossAttack();
        }
      } else if (b.phase === 'dying') {
        b.deathTimer = (b.deathTimer ?? BOSS_DEATH_ANIM_SEC) - dt;
        b.deathBoomAccum = (b.deathBoomAccum ?? 0) + dt;
        if ((b.deathBoomAccum ?? 0) >= 0.28) {
          b.deathBoomAccum = 0;
          audioEngine.explosion(false);
          const bx = (b.x ?? this.W / 2) + (Math.random() - 0.5) * 70 * this.SC;
          const by = (b.y ?? 60) + (Math.random() - 0.5) * 50 * this.SC;
          this.shatterVoxel(bx, by, Math.random() < 0.5 ? '#FFFFFF' : b.config.color, 12);
          if (b.id === 'sol' || b.id === 'opus') {
            audioEngine.error413();
            this.spawn413Burst(bx, by, 5, false);
          }
          s.fxRings.push({
            x: bx, y: by, r: 4,
            maxR: 55 * this.SC, color: '#FFFFFF', life: 0.3
          });
        }
        if ((b.deathTimer ?? 0) <= 0) {
          b.phase = 'dead';
          this.finishBossDeath();
        }
      } else {
        // attacking / exhausted — strict <=120s pacing clock
        b.elapsed = (b.elapsed ?? 0) + dt;
        const pacing = getBossPacingState(b.elapsed);
        b.phaseLabel = pacing.phaseLabel;
        b.x =
          this.W / 2 +
          Math.sin(this.TM * (b.phase === 'exhausted' ? 0.4 : 1.1)) *
            Math.min(46 * this.SC, this.W * 0.09);

        // Enrage transitions
        if (pacing.forceExhausted && b.phase === 'attacking') {
          b.phase = 'exhausted';
          b.exhaustTimer = Number.POSITIVE_INFINITY;
          b.requiredAction = null as unknown as DefenseAction;
          b.requiredPrompt = '';
          this.showToast(
            `${b.config.name} ${this.state.lang === 'ru' ? 'ЯДЕРНЫЙ РАСПАД!' : 'CORE MELTDOWN!'}`,
            'danger'
          );
        }
        if (pacing.forceMeltdown && b.hp > 0) {
          b.hp = 0;
          this.enterBossDying(b);
        }

        if (b.id === 'sol' && b.phase === 'exhausted' && Math.random() < 0.25) {
          s.particles.push({
            x: (b.x ?? 0) + (Math.random() - 0.5) * 44 * this.SC,
            y: (b.y ?? 0) - 16 * this.SC,
            vx: (Math.random() - 0.5) * 18,
            vy: -35 - Math.random() * 25,
            life: 0.7,
            maxLife: 0.7,
            size: 4 * this.SC,
            color: '#9CA3AF',
            gravity: 0,
            shape: 'circle'
          });
        }

        if (s.boss && b.phase === 'attacking') {
          b.attackTimer = getAcceleratedAttackTimer(b.attackTimer ?? 0, !!b.armedDefense, dt);
          if ((b.attackTimer ?? 0) <= 0) {
            this.resolveBossShot();
          }
        } else if (s.boss && b.phase === 'exhausted') {
          if (Number.isFinite(b.exhaustTimer)) {
            b.exhaustTimer = (b.exhaustTimer ?? 0) - dt;
            if ((b.exhaustTimer ?? 0) <= 0 && !pacing.forceExhausted) {
              this.queueNextBossAttack();
            }
          }
        }
      }
    } else {
      // ---- Regular waves ----
      s.animAccum = (s.animAccum ?? 0) + dt;
      if (s.animAccum >= 0.45) {
        s.animAccum = 0;
        this.animFrame = 1 - this.animFrame;
        s.animFrame = this.animFrame;
      }

      const alive = s.invaders.filter((i) => i.alive);
      if (alive.length === 0) {
        this.onWaveCleared();
      } else {
        const aliveRatio = alive.length / Math.max(1, s.invaders.length);
        const speed =
          computeWaveSpeed(s.wave, s.gameMode, this.SC, this.W, aliveRatio) *
          this.harnessSpeedBonus;
        if ((s.cryoTimer ?? 0) <= 0) {
          let hitEdge = false;
          for (const inv of alive) {
            inv.x += this.formationDir * speed * dt;
            if (inv.x < 26 || inv.x > this.W - 26) hitEdge = true;
          }
          if (hitEdge) {
            this.formationDir *= -1;
            const stepY = computeWaveDescentStep(this.H, s.gameMode);
            for (const inv of alive) {
              inv.y += stepY;
              inv.x = Math.max(26, Math.min(this.W - 26, inv.x));
            }
          }
        }
      }

      if (this.invulnTimer <= 0) {
        const breacher = alive.find((i) => i.y >= this.DY);
        if (breacher) this.takePlayerDamage(breacher);
      }
    }

    this.updateBolts(dt);
    this.updateShards(dt);
    this.updateParticlesFx(dt);
    this.updateSnapStatus();
    this.updateHUD();
  }

  // =========================================================================
  // Render — CRITICAL: every alive invader + active boss are ALWAYS drawn.
  // =========================================================================

  private render(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const s = this.state;
    const pal = getPalette(s.theme);
    const W = this.W;
    const H = this.H;
    const scale = this.SC;
    const time = this.TM;

    this.lastRenderedInvaders = 0;
    this.lastRenderedBoss = 0;

    // CRITICAL: re-assert the DPR transform every frame and clear the FULL
    // canvas before drawing. Without this, a resize/reset that left the
    // backing store larger than state.width/height kept stale ghost pixels
    // (rings/ship/danger line) outside the live playfield rect.
    const dpr = s.dpr && s.dpr > 0 ? s.dpr : 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    ctx.save();
    if (this.shake > 0) {
      ctx.translate((Math.random() - 0.5) * this.shake, (Math.random() - 0.5) * this.shake);
    }

    ctx.fillStyle = pal.bg;
    // Overshoot by the shake amount so translated frames never expose an
    // unpainted edge strip (another source of ghost remnants).
    const shakePad = this.shake > 0 ? Math.ceil(this.shake) + 2 : 0;
    ctx.fillRect(-shakePad, -shakePad, W + shakePad * 2, H + shakePad * 2);
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    const step = Math.max(28, Math.round(38 * scale));
    const gridYOff = s.runMode === 'outro' && s.outro ? (s.outro.gridScroll ?? 0) % step : 0;
    for (let x = 0; x < W; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, H);
      ctx.stroke();
    }
    for (let y = gridYOff - step; y < H; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }

    // Warp stars & launch trail during outro
    if (s.runMode === 'outro' && s.outro) {
      const o = s.outro;
      const p = Math.max(0, Math.min(1, ((o.t ?? 0) - 0.55) / 2.9));
      const streakLen = 6 + Math.pow(p, 2.0) * 95;
      ctx.save();
      for (const st of o.warpStars ?? []) {
        ctx.strokeStyle = st.color;
        ctx.globalAlpha = 0.28 + p * 0.65;
        ctx.lineWidth = st.w;
        ctx.beginPath();
        ctx.moveTo(st.x, st.y);
        ctx.lineTo(st.x, st.y - streakLen * st.speed);
        ctx.stroke();
      }
      ctx.restore();

      if ((o.t ?? 0) >= 0.45 && this.PY > -120) {
        const flameLen = (26 + Math.pow(p, 1.8) * 175) * scale;
        const flameW = (10 + p * 14) * scale;
        const grad = ctx.createLinearGradient(
          this.PX, this.PY + 12 * scale,
          this.PX, this.PY + 12 * scale + flameLen
        );
        grad.addColorStop(0, '#FFFFFF');
        grad.addColorStop(0.25, '#00E5FF');
        grad.addColorStop(0.65, '#FF2E93');
        grad.addColorStop(1, 'rgba(124,92,255,0)');
        ctx.save();
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.moveTo(this.PX - flameW * 0.5, this.PY + 10 * scale);
        ctx.lineTo(this.PX + flameW * 0.5, this.PY + 10 * scale);
        ctx.lineTo(this.PX, this.PY + 14 * scale + flameLen);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }

      if ((o.t ?? 0) >= 3.57) {
        const trailAlpha = Math.max(0, 1 - ((o.t ?? 0) - 3.57) / 0.75);
        ctx.save();
        ctx.globalAlpha = trailAlpha;
        const tGrad = ctx.createLinearGradient(this.PX - 18, 0, this.PX + 18, 0);
        tGrad.addColorStop(0, 'rgba(0,229,255,0)');
        tGrad.addColorStop(0.35, '#00E5FF');
        tGrad.addColorStop(0.5, '#FFFFFF');
        tGrad.addColorStop(0.65, '#FF2E93');
        tGrad.addColorStop(1, 'rgba(255,46,147,0)');
        ctx.fillStyle = tGrad;
        ctx.fillRect(
          this.PX - 18 * scale,
          Math.max(0, o.launchTrailTop ?? 0),
          36 * scale,
          (o.targetY ?? H) - Math.max(0, o.launchTrailTop ?? 0)
        );
        ctx.restore();
      }
    }

    if (s.runMode !== 'outro') {
      ctx.save();
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, this.DY);
      ctx.lineTo(W, this.DY);
      ctx.stroke();
      ctx.fillStyle = 'rgba(239, 68, 68, 0.65)';
      ctx.font = '700 9px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText('PERIMETER // DANGER ZONE', 8, this.DY - 4);
      ctx.restore();
    }

    for (const sh of s.shardDrops) {
      drawVoxelBlock(ctx, sh.x - 3, sh.y - 3, 6, 6, 2, pal.gold);
    }

    for (const b of s.bolts) {
      if (b.trail.length > 1) {
        const piercing = this.boltMeta.get(b.id)?.piercing ?? false;
        drawBoltWithGlow(ctx, b.trail, b.color, piercing, scale);
      }
    }

    for (const r of s.fxRings) {
      drawExplosionRing(
        ctx, r.x, r.y,
        Math.max(2, r.r),
        Math.max(r.maxR ?? r.r * 2, r.r),
        r.color,
        Math.min(1, Math.max(0, r.life * 2)),
        scale
      );
    }
    for (const bm of s.fxBeams) {
      drawHyperBeam(
        ctx, bm.x1, bm.y1, bm.x2, bm.y2,
        bm.width || 11, bm.color,
        Math.max(0, bm.life * 2.2), scale
      );
    }
    for (const ln of s.fxLightning) {
      const pts = ln.points ?? [];
      if (pts.length >= 2) {
        drawFractalLightning(ctx, pts, ln.color, Math.max(0, ln.life * 3), scale);
      }
    }

    // Vortex swirls (gravity wells left behind by VORTEX/GRAVITY words).
    for (const v of s.vortexSwirls ?? []) {
      const prog = Math.max(0, v.life / v.maxLife);
      drawVortexSwirl(
        ctx, v.x, v.y,
        v.radius * (0.7 + 0.3 * prog),
        v.angle, v.color,
        Math.min(1, prog * 1.6), scale
      );
    }

    // Cryo shards drifting down after an ICE/FROST freeze blast.
    for (const sh of s.iceShards ?? []) {
      const a = Math.max(0, sh.life / sh.maxLife);
      ctx.save();
      ctx.translate(sh.x, sh.y);
      ctx.rotate(sh.rot);
      ctx.globalAlpha = a;
      ctx.fillStyle = '#BAE6FD';
      ctx.shadowColor = '#38BDF8';
      ctx.shadowBlur = 6;
      const sz = sh.size;
      ctx.beginPath();
      ctx.moveTo(0, -sz);
      ctx.lineTo(sz * 0.7, 0);
      ctx.lineTo(0, sz);
      ctx.lineTo(-sz * 0.7, 0);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    for (const p of s.particles) {
      ctx.globalAlpha = Math.max(0, p.life);
      const size = p.size ?? 4;
      drawVoxelBlock(ctx, p.x, p.y, size, size, size * 0.45, p.color);
    }
    ctx.globalAlpha = 1;

    for (const ai of s.afterimages ?? []) {
      drawSubQShip(ctx, {
        x: ai.x, y: ai.y,
        stage: this.getShipStage(),
        scale,
        t: time,
        alpha: Math.max(0, ai.life),
        theme: s.theme,
        energyShield: 0,
        blockShieldActive: false,
        blockShieldFlash: 0,
        counterFlashTimer: 0,
        chargeLen: 0,
        drones: 0
      });
    }

    // Muzzle flashes at the ship pylons on word fire.
    for (const m of s.muzzleFlashes ?? []) {
      const prog = Math.max(0, m.life / m.maxLife);
      drawMuzzleFlash(ctx, m.x, m.y, m.color, m.radius * (0.6 + 0.4 * prog), prog);
    }

    const blinkHide = this.invulnTimer > 0 && Math.floor(time * 16) % 2 === 0;
    if (!blinkHide) {
      drawSubQShip(ctx, {
        x: this.PX,
        y: this.PY,
        stage: this.getShipStage(),
        scale,
        t: time,
        alpha: 1,
        theme: s.theme,
        energyShield: s.energyShield ? 1 : 0,
        blockShieldActive: !!s.blockShieldActive,
        blockShieldFlash: s.blockShieldFlash ?? 0,
        counterFlashTimer: s.counterFlashTimer ?? 0,
        chargeLen: Math.min(12, this.cfg.wordInput.value.length * 1.2),
        drones: s.drones
      });
    }

    // ===== CRITICAL FIX: render EVERY alive invader every frame =====
    const cryoT = s.cryoTimer ?? 0;
    for (const inv of s.invaders) {
      if (!inv.alive) continue;
      drawVoxelInvader(ctx, inv, {
        frame: this.animFrame,
        scale,
        dangerY: this.DY,
        cryoTimer: cryoT,
        time,
        theme: s.theme,
        activeLang: s.lang
      });
      this.lastRenderedInvaders++;
    }

    // ===== CRITICAL FIX: render active boss every frame =====
    if (s.boss && s.boss.phase !== 'dead') {
      const b = s.boss;
      drawActiveBoss(ctx, b, {
        width: W,
        height: H,
        scale,
        time,
        theme: s.theme,
        activeLang: s.lang,
        playerX: this.PX,
        playerY: this.PY,
        bossElapsedSec: b.elapsed ?? 0,
        bossMaxSec: BOSS_MAX_DURATION_SEC,
        phaseLabel: b.phaseLabel
      });
      this.lastRenderedBoss = 1;
    }

    // Multi-kill spec-word chips streaming toward the top context bar.
    for (const m of s.multiKillTokens ?? []) {
      const a = Math.max(0, Math.min(1, (1 - m.t) * 1.4));
      drawMultiKillTokenChip(ctx, m.x, m.y, m.label, m.color, a, scale);
    }

    // Cryo field overlay while the freeze timer is running.
    if ((s.cryoTimer ?? 0) > 0) {
      drawCryoFieldOverlay(ctx, W, H, s.cryoTimer ?? 0, time);
    }

    for (const f of s.floatTexts) {
      ctx.globalAlpha = Math.max(0, f.life);
      ctx.fillStyle = f.color;
      ctx.font = `800 ${f.size}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;

    for (const ep of s.errorParticles) {
      const maxLife = ep.maxLife || 1;
      const age = maxLife - ep.life;
      const popScale = age < 0.12 ? 0.4 + (age / 0.12) * 0.78 : 1.0;
      const alpha = Math.min(1, ep.life / (maxLife * 0.42));
      ctx.save();
      ctx.translate(ep.x, ep.y);
      ctx.rotate(ep.rot ?? 0);
      ctx.scale(popScale, popScale);
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.font = `800 ${ep.size ?? 12}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = ep.color === '#ffffff' ? '#ff3355' : ep.color;
      ctx.shadowBlur = 10;
      ctx.fillStyle = ep.color;
      ctx.fillText(ep.text, 0, 0);
      ctx.restore();
    }

    for (const eb of s.errorBanners) {
      const ebbx = eb.x ?? this.W / 2;
      const ebby = eb.y ?? this.H / 2;
      const maxLife = eb.maxLife ?? eb.life;
      const age = maxLife - eb.life;
      const popScale = age < 0.14 ? 0.65 + (age / 0.14) * 0.42 : 1.0;
      const alpha = Math.min(1, eb.life / 0.45);
      const glitchX = age < 0.35 ? (Math.random() - 0.5) * 6 : 0;
      const fs = Math.max(12, Math.round(15 * scale));
      ctx.save();
      ctx.translate(ebbx + glitchX, ebby);
      ctx.scale(popScale, popScale);
      ctx.globalAlpha = Math.max(0, alpha);
      ctx.font = `800 ${fs}px "JetBrains Mono", monospace`;
      const tw = ctx.measureText(eb.text).width + 24;
      const ph = fs + 14;
      ctx.fillStyle = 'rgba(18, 6, 12, 0.92)';
      ctx.strokeStyle = '#ff3355';
      ctx.lineWidth = 2;
      ctx.shadowColor = '#ff3355';
      ctx.shadowBlur = 16;
      ctx.beginPath();
      ctx.roundRect(-tw / 2, -ph / 2, tw, ph, 6);
      ctx.fill();
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#ff9900';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(eb.text, 0, 0.5);
      ctx.restore();
    }

    if (s.runMode === 'outro' && s.outro) {
      drawWarpOutroHUD(ctx, s.outro, {
        width: W,
        height: H,
        scale,
        theme: s.theme
      });
      if ((s.outro.flashAlpha ?? 0) > 0) {
        ctx.fillStyle = `rgba(220, 252, 255, ${s.outro.flashAlpha})`;
        ctx.fillRect(-30, -30, W + 60, H + 60);
      }
    }

    // Elemental screen flashes — drawn last so they wash over the frame.
    for (const f of s.screenFlashes ?? []) {
      const prog = Math.max(0, f.life / f.maxLife);
      ctx.fillStyle = f.color;
      ctx.globalAlpha = f.alpha * prog;
      ctx.fillRect(-shakePad - 10, -shakePad - 10, W + shakePad * 2 + 20, H + shakePad * 2 + 20);
    }
    ctx.globalAlpha = 1;

    ctx.restore();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.syncVisualViewport);
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', this.syncVisualViewport);
      window.visualViewport.removeEventListener('scroll', this.syncVisualViewport);
    }
    this.snapQueue?.stop();
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = null;
    audioEngine.setOstDuck(false);
  }
}

export function createGameEngine(config: EngineConfig): GameEngine {
  return new GameEngine(config);
}
