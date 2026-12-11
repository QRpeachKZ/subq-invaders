// Core type definitions for SUBQ // INVADERS (CONTEXTMAXX 4M)

export type GameMode = 'lite' | 'true4m';
export type RunMode = 'prestart' | 'playing' | 'paused' | 'outro' | 'gameover' | 'callsign' | 'cert';
export type Theme = 'obsidian' | 'paper';
export type Lang = 'en' | 'ru';
export type KeyboardMode = 'docked' | 'native';
export type League = 'PC' | 'MOBILE';
export type BossId = 'sol' | 'opus' | 'subq';
export type DefenseAction = 'dodge' | 'defend' | 'counter' | 'reflect';
export type InvaderType = 'squid' | 'crab' | 'octopus';
export type WordFx = 'lightning' | 'explosion' | 'cryo' | 'beam' | 'vortex';
export type ShipStage = 1 | 2 | 3 | 4 | 5;

export interface RankDef {
  code: string;
  name: string;
  mult: number;
  color: string;
  bpm: number;
  threshold: number;
}

export interface BossConfig {
  id: BossId;
  name: string;
  subtitle: string;
  maxHp: number;
  defenses: DefenseAction[];
  color: string;
  beamColor: string;
  milestoneTokens: number;
}

export interface WordEntry {
  en: string;
  ru: string;
  fx: WordFx;
  color: string;
}

export interface Invader {
  id: number;
  type: InvaderType;
  alive: boolean;
  isWordEnemy: boolean;
  wordObj: WordEntry | null;
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  frame: number;
  freezeT: number;
  hitT: number;
  scoreValue: number;
}

export type BossPhase = 'intro' | 'attacking' | 'exhausted' | 'dying' | 'dead';

export interface ActiveBoss {
  id: BossId;
  config: BossConfig;
  hp: number;
  maxHp: number;
  phase: BossPhase;
  elapsed: number;
  dieT: number;
  attackTimer: number;
  attacksPerCycle: number;
  attacksDone: number;
  requiredAction: DefenseAction;
  armedDefense: DefenseAction | null;
  phaseLabel: string;
  damageDealt: number;
  totalAttacks: number;
  // Optional runtime fields populated by the boss lifecycle
  x?: number;
  y?: number;
  targetY?: number;
  startX?: number;
  startY?: number;
  targetX?: number;
  introTimer?: number;
  introDuration?: number;
  exhaustTimer?: number;
  exhaustDuration?: number;
  attackDuration?: number;
  attacksLeft?: number;
  requiredPrompt?: string;
  deathTimer?: number;
  deathBoomAccum?: number;
}

export interface Bolt {
  id: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  cx: number;
  cy: number;
  t: number;
  speed: number;
  color: string;
  damage: number;
  targetId: number | null;
  isPlayerBolt: boolean;
  curveDir: -1 | 1;
  alive: boolean;
  trail: { x: number; y: number }[];
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  gravity: number;
  shape: 'square' | 'circle' | 'shard';
}

export interface FxRing {
  x: number;
  y: number;
  r: number;
  maxR: number;
  life: number;
  maxLife?: number;
  color: string;
}

export interface FxBeam {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  life: number;
  maxLife?: number;
  color: string;
}

export interface FxLightning {
  points: { x: number; y: number }[];
  life: number;
  maxLife: number;
  color: string;
}

export interface ShardDrop {
  x: number;
  y: number;
  vx: number;
  vy: number;
  value: number;
  life: number;
  magnetized: boolean;
  color: string;
}

export interface FloatText {
  x: number;
  y: number;
  text: string;
  life: number;
  maxLife: number;
  color: string;
  size: number;
  vy?: number;
}

export interface ErrorParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  text: string;
  color: string;
  size?: number;
  rot?: number;
  vRot?: number;
}

export interface ErrorBanner {
  text: string;
  sub: string;
  t: number;
  life: number;
  color: string;
  x?: number;
  y?: number;
  maxLife?: number;
}

export interface Toast {
  text: string;
  sub: string;
  t: number;
  life: number;
  kind: 'info' | 'warn' | 'danger' | 'success';
}

export interface WarpStar {
  x: number;
  y: number;
  speed: number;
  color: string;
  w: number;
}

export interface OutroState {
  active: boolean;
  t: number;
  stage: number;
  duration?: number;
  startX?: number;
  startY?: number;
  targetX?: number;
  targetY?: number;
  currentTokens?: number;
  lastMilestoneIdx?: number;
  milestoneFlashTimer?: number;
  milestoneLabel?: string;
  milestoneColor?: string;
  boomFired?: boolean;
  gridScroll?: number;
  launchTrailTop?: number;
  flashAlpha?: number;
  warpStars?: WarpStar[];
}

export interface SnapEvaluation {
  ok: boolean;
  model: string;
  coherentNoul: number | null;
  qualityScore: number | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  status: 'ok' | 'error' | 'offline';
  httpStatus: number | null;
  error: string | null;
  raw: unknown;
}

export interface SavantVerdict {
  callsign: string;
  verdict: string;
  highlightedWords: string[];
  model: string;
  fallback: boolean;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  error: string | null;
}

export type KeyStatus =
  | 'ready'
  | 'snap-only'
  | 'savant-only'
  | 'early-access'
  | 'invalid-key'
  | 'forbidden'
  | 'offline'
  | 'error';

export interface KeyVerificationResult {
  ok: boolean;
  status: KeyStatus;
  httpStatus: number | null;
  snapAvailable: boolean;
  savantAvailable: boolean;
  models: string[];
  message: string;
  latencyMs: number;
}

export interface LeaderboardEntry {
  name: string;
  time: number;
  rank: string;
  league: League;
  mode: GameMode;
  me?: boolean;
}

export interface True4MCheckpoint {
  version: 1;
  realTokens: number;
  runTime: number;
  wave: number;
  bossesDefeated: BossId[];
  drones: number;
  railLevel: number;
  energyShield: boolean;
  shards: number;
  typedWordsSample: string[];
  wordCount: number;
  nickname: string;
  savedAt: number;
  harnessWavesCompleted?: number;
  totalDuplicatedWords?: number;
}

// ---------------------------------------------------------------------------
// SubQ Harness + arcade FX types (Stage A1)
// ---------------------------------------------------------------------------

export type HarnessFormation = 'phalanx' | 'pincer' | 'swarm' | 'fortress' | 'chevron';

export interface HarnessDirective {
  taunt: string;
  formation: HarnessFormation;
  specialWords: string[];
  speedBonus: number;
  source: 'savant-live' | 'harness-sim';
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  waveNumber: number;
}

export interface ScreenFlash {
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
}

export interface VortexSwirl {
  x: number;
  y: number;
  radius: number;
  life: number;
  maxLife: number;
  color: string;
  angle: number;
}

export interface IceShard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  life: number;
  maxLife: number;
}

export interface MuzzleFlash {
  x: number;
  y: number;
  color: string;
  radius: number;
  life: number;
  maxLife: number;
}

export interface MultiKillTokenParticle {
  x: number;
  y: number;
  tx: number;
  ty: number;
  label: string;
  color: string;
  t: number;
  speed: number;
}

export interface UpgradeState {
  hp: number;
  maxHp: number;
  drones: number;
  maxDrones: number;
  railLevel: number;
  maxRailLevel: number;
  energyShield: boolean;
  shieldCharges: number;
  overdriveCount: number;
  maxOverdrives: number;
}

export interface GameState {
  runMode: RunMode;
  gameMode: GameMode;
  theme: Theme;
  lang: Lang;
  keyboardMode: KeyboardMode;
  nickname: string;
  hasApiKey: boolean;
  subqLive: boolean;

  tokens: number;
  realTokens: number;
  comboPoints: number;
  rankIdx: number;
  peakRankIdx: number;
  hp: number;
  maxHp: number;
  wave: number;
  runTime: number;
  speedScale: number;

  invaders: Invader[];
  boss: ActiveBoss | null;
  bolts: Bolt[];
  particles: Particle[];
  fxRings: FxRing[];
  fxBeams: FxBeam[];
  fxLightning: FxLightning[];
  shardDrops: ShardDrop[];
  floatTexts: FloatText[];
  errorParticles: ErrorParticle[];
  errorBanners: ErrorBanner[];
  toasts: Toast[];

  typedWords: string[];
  typedWordsSample: string[];
  wordCount: number;
  combatLog: string[];

  drones: number;
  railLevel: number;
  energyShield: boolean;
  shieldCharges: number;
  overdriveCount: number;
  shards: number;

  snapRequests: number;
  snapInputTokens: number;
  snapOutputTokens: number;
  snapNoul: number | null;
  snapQuality: number | null;
  snapBoostT: number;
  snapSpamWarnT: number;

  savantResult: SavantVerdict | null;
  checkpoint: True4MCheckpoint | null;

  outro: OutroState | null;
  victoryT: number;

  // Optional warp-outro runtime mirrors (kept in sync with outro state)
  currentTokens?: number;
  lastMilestoneIdx?: number;
  milestoneFlashTimer?: number;
  milestoneLabel?: string;
  milestoneColor?: string;
  boomFired?: boolean;
  gridScroll?: number;
  launchTrailTop?: number;
  flashAlpha?: number;
  warpStars?: WarpStar[];
  startX?: number;
  startY?: number;
  targetX?: number;
  targetY?: number;

  // ---- Runtime-only fields (engine-owned, never serialized) ----
  width?: number;
  height?: number;
  dpr?: number;
  scale?: number;
  time?: number;
  playerX?: number;
  playerY?: number;
  dangerY?: number;
  formationDir?: number;
  animFrame?: number;
  animAccum?: number;
  shake?: number;
  invulnTimer?: number;
  dashOffsetX?: number;
  dashTimer?: number;
  afterimages?: { x: number; y: number; life: number }[];
  blockShieldActive?: boolean;
  blockShieldFlash?: number;
  counterFlashTimer?: number;
  decayTimer?: number;
  freezeDecayTimer?: number;
  cryoTimer?: number;
  upgPool?: number;
  nextUpgCost?: number;
  upgStep?: number;
  panicUses?: number;
  lastWord?: string;
  wordStartTime?: number;

  // ---- Snap toggle + SubQ Harness / FX runtime state ----
  snapEnabled?: boolean;
  screenFlashes?: ScreenFlash[];
  vortexSwirls?: VortexSwirl[];
  iceShards?: IceShard[];
  muzzleFlashes?: MuzzleFlash[];
  multiKillTokens?: MultiKillTokenParticle[];
  lastHarnessDirective?: HarnessDirective | null;
  waveWordBuffer?: string[];
  totalDuplicatedWords?: number;
  harnessPending?: boolean;
  activeBossTrack?: string | null;
}
