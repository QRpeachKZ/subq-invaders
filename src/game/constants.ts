import type {
  BossConfig,
  BossId,
  DefenseAction,
  GameMode,
  InvaderType,
  LeaderboardEntry,
  League,
  RankDef,
  WordEntry
} from './types';

export const TARGET_TOKENS = 4_000_000;
export const MILESTONE_SOL = 512_000;
export const MILESTONE_OPUS = 1_000_000;
export const MILESTONE_SUBQ = 1_900_000;

export const BOSS_MAX_DURATION_SEC = 120;
export const BOSS_INTRO_SEC = 2.0;
export const BOSS_ATTACK_TIMER_SEC = 3.0;
export const BOSS_TOUCH_ATTACK_TIMER_SEC = 3.6;
export const BOSS_EXHAUSTED_SEC = 8.0;
export const BOSS_DEATH_ANIM_SEC = 2.0;

export const RANKS: RankDef[] = [
  { code: 'D',   name: 'DRIBBLE',      mult: 1,    color: '#8E95A9', bpm: 104, threshold: 0 },
  { code: 'C',   name: 'COHERENT',     mult: 3,    color: '#00E5FF', bpm: 109, threshold: 20 },
  { code: 'B',   name: 'BRILLIANT',    mult: 10,   color: '#38BDF8', bpm: 114, threshold: 45 },
  { code: 'A',   name: 'ARTICULATE',   mult: 30,   color: '#7C5CFF', bpm: 119, threshold: 75 },
  { code: 'S',   name: 'SAVANT',       mult: 100,  color: '#A855F7', bpm: 124, threshold: 115 },
  { code: 'SS',  name: 'SUBQUADRATIC', mult: 300,  color: '#FF2E93', bpm: 129, threshold: 165 },
  { code: 'SSS', name: 'SINGULARITY',  mult: 1000, color: '#FFB800', bpm: 134, threshold: 225 }
];

export interface DefenseGroupDef {
  ruLabels: string[];
  enLabels: string[];
  accept: Set<string>;
  color: string;
}

export const DEFENSE_GROUPS: Record<DefenseAction, DefenseGroupDef> = {
  dodge: {
    ruLabels: ['УКЛОНЕНИЕ', 'УВОРОТ'],
    enLabels: ['DODGE', 'EVADE'],
    accept: new Set(['уклонение', 'уворот', 'dodge', 'evade']),
    color: '#00E5FF'
  },
  defend: {
    ruLabels: ['ЗАЩИТА', 'БЛОК'],
    enLabels: ['DEFEND', 'BLOCK'],
    accept: new Set(['защита', 'блок', 'defend', 'block']),
    color: '#10B981'
  },
  counter: {
    ruLabels: ['КОНТРАТАКА'],
    enLabels: ['COUNTER'],
    accept: new Set(['контратака', 'контракта', 'counter']),
    color: '#FFB800'
  },
  reflect: {
    ruLabels: ['ОТРАЖЕНИЕ'],
    enLabels: ['REFLECT'],
    accept: new Set(['отражение', 'reflect']),
    color: '#FF2E93'
  }
};

export const BOSS_CONFIGS: Record<BossId, BossConfig> = {
  sol: {
    id: 'sol',
    name: 'GPT 6.2 SOL',
    subtitle: '512K SOLAR CONTEXT CORE',
    maxHp: 140,
    defenses: ['dodge'],
    color: '#FFB800',
    beamColor: '#FF6B1A',
    milestoneTokens: MILESTONE_SOL
  },
  opus: {
    id: 'opus',
    name: 'OPUS 5.5',
    subtitle: '1M OCTOPUS REASONER',
    maxHp: 200,
    defenses: ['dodge', 'defend'],
    color: '#FF6B1A',
    beamColor: '#FF2E93',
    milestoneTokens: MILESTONE_OPUS
  },
  subq: {
    id: 'subq',
    name: 'SUBQ',
    subtitle: '1.9M SINGULARITY PRISM',
    maxHp: 260,
    defenses: ['dodge', 'defend', 'counter', 'reflect'],
    color: '#00E5FF',
    beamColor: '#FF2E93',
    milestoneTokens: MILESTONE_SUBQ
  }
};

export const BOSS_ORDER: BossId[] = ['sol', 'opus', 'subq'];

export const SECRET_BOSS_FX_WORDS: Set<string> = new Set([
  'молния', 'шок', 'взрыв', 'огонь', 'пламя', 'лед', 'лёд', 'мороз',
  'лазер', 'ликвидация', 'бум', 'стоп', 'шторм', 'коллапс',
  'запрет', 'бан', 'отмена', 'удалить', 'стереть', 'цензура', 'блок', 'аннигиляция',
  'lightning', 'shock', 'blast', 'explosion', 'fire', 'flame', 'ice', 'freeze',
  'laser', 'annihilate', 'boom', 'stop', 'storm', 'collapse',
  'forbid', 'ban', 'cancel', 'delete', 'erase', 'censor', 'block', 'purge', 'null', 'override'
]);

export const WORD_BANK: WordEntry[] = [
  { en: 'SHOCK',         ru: 'ШОК',           fx: 'lightning', color: '#00E5FF' },
  { en: 'SPARK',         ru: 'ИСКРА',         fx: 'lightning', color: '#00E5FF' },
  { en: 'LIGHTNING',     ru: 'МОЛНИЯ',        fx: 'lightning', color: '#00E5FF' },
  { en: 'THUNDERBOLT',   ru: 'РАЗРЯД',        fx: 'lightning', color: '#00E5FF' },
  { en: 'FIRE',          ru: 'ОГОНЬ',         fx: 'explosion', color: '#FF2E93' },
  { en: 'BLAST',         ru: 'ВЗРЫВ',         fx: 'explosion', color: '#FF2E93' },
  { en: 'FLAME',         ru: 'ПЛАМЯ',         fx: 'explosion', color: '#FF2E93' },
  { en: 'DETONATION',    ru: 'ДЕТОНАЦИЯ',     fx: 'explosion', color: '#FF2E93' },
  { en: 'SUPERNOVA',     ru: 'СВЕРХНОВАЯ',    fx: 'explosion', color: '#FFB800' },
  { en: 'ICE',           ru: 'ЛЕД',           fx: 'cryo',      color: '#38BDF8' },
  { en: 'FROST',         ru: 'ХОЛОД',         fx: 'cryo',      color: '#38BDF8' },
  { en: 'FREEZE',        ru: 'МОРОЗ',         fx: 'cryo',      color: '#38BDF8' },
  { en: 'BLIZZARD',      ru: 'ЗАМОРОЗКА',     fx: 'cryo',      color: '#38BDF8' },
  { en: 'BEAM',          ru: 'ЛУЧ',           fx: 'beam',      color: '#7C5CFF' },
  { en: 'PURGE',         ru: 'ЗАЧИСТКА',      fx: 'beam',      color: '#7C5CFF' },
  { en: 'LIQUIDATION',   ru: 'ЛИКВИДАЦИЯ',    fx: 'beam',      color: '#FF2E93' },
  { en: 'ANNIHILATION',  ru: 'АННИГИЛЯЦИЯ',   fx: 'beam',      color: '#FFB800' },
  { en: 'VORTEX',        ru: 'ВИХРЬ',         fx: 'vortex',    color: '#A855F7' },
  { en: 'GRAVITY',       ru: 'ГРАВИТАЦИЯ',    fx: 'vortex',    color: '#A855F7' },
  { en: 'SINGULARITY',   ru: 'СИНГУЛЯРНОСТЬ', fx: 'vortex',    color: '#FFB800' }
];

export const PANIC_WORDS: Set<string> = new Set(['бум', 'взрыв', 'стоп', 'boom', 'blast', 'stop']);

export const EMOJI_KEYS: string[] = ['⚡', '🔥', '🧨', '💥', '💣', '🚀'];

export const SUBQ_SHOT_COLORS: string[] = ['#00E5FF', '#7C5CFF', '#FF2E93', '#FFB800'];

export const INVADER_MATRICES: Record<InvaderType, string[][]> = {
  squid: [
    ['..11..', '.1111.', '110111', '111111', '.1..1.', '1.11.1'],
    ['..11..', '.1111.', '110111', '111111', '1.11.1', '.1..1.']
  ],
  crab: [
    ['.1...1.', '..1.1..', '.11111.', '1101011', '1111111', '1.111.1', '..1.1..'],
    ['.1...1.', '1.1.1.1', '1111111', '1101011', '.11111.', '..1.1..', '.1...1.']
  ],
  octopus: [
    ['..1111..', '.111111.', '11011011', '11111111', '..1..1..', '.1.11.1.'],
    ['..1111..', '.111111.', '11011011', '11111111', '.1.11.1.', '1......1']
  ]
};

export const LEADERBOARD_SEED: Record<League, LeaderboardEntry[]> = {
  PC: [
    { name: 'HYPER_V', time: 174.1, rank: 'SSS', league: 'PC', mode: 'lite' },
    { name: 'SYNAPSE', time: 186.4, rank: 'SSS', league: 'PC', mode: 'lite' },
    { name: 'KAI_99',  time: 198.6, rank: 'SS',  league: 'PC', mode: 'lite' },
    { name: 'BYTE_M',  time: 214.9, rank: 'S',   league: 'PC', mode: 'lite' }
  ],
  MOBILE: [
    { name: 'THUMB_Z', time: 218.2, rank: 'SS',  league: 'MOBILE', mode: 'lite' },
    { name: 'SWIFT_Q', time: 235.8, rank: 'S',   league: 'MOBILE', mode: 'lite' },
    { name: 'MOB_01',  time: 252.5, rank: 'A',   league: 'MOBILE', mode: 'lite' },
    { name: 'TAP_X',   time: 270.0, rank: 'A',   league: 'MOBILE', mode: 'lite' }
  ]
};

// Seed entries are duplicated per mode so LITE and TRUE 4M boards each
// start populated; stored local entries are layered on top at runtime.
export const LEADERBOARD_SEED_TRUE4M: Record<League, LeaderboardEntry[]> = {
  PC: [
    { name: 'MARATH',  time: 402.5, rank: 'SSS', league: 'PC', mode: 'true4m' },
    { name: 'ENDURO',  time: 438.0, rank: 'SS',  league: 'PC', mode: 'true4m' },
    { name: 'STEADY',  time: 471.2, rank: 'S',   league: 'PC', mode: 'true4m' }
  ],
  MOBILE: [
    { name: 'POCKET',  time: 455.9, rank: 'SS',  league: 'MOBILE', mode: 'true4m' },
    { name: 'THUMB4M', time: 489.4, rank: 'S',   league: 'MOBILE', mode: 'true4m' }
  ]
};

export const NICKNAME_MIN_LEN = 2;
export const NICKNAME_MAX_LEN = 12;
export const NICKNAME_PATTERN = /^[A-Za-z0-9_-]+$/;

export const KBD_HEIGHT_MIN = 140;
export const KBD_HEIGHT_MAX = 340;
export const KBD_HEIGHT_DEFAULT = 220;

export function seedEntriesFor(league: League, mode: GameMode): LeaderboardEntry[] {
  const lite = LEADERBOARD_SEED[league];
  const t4m = LEADERBOARD_SEED_TRUE4M[league];
  return mode === 'lite' ? lite : t4m;
}
