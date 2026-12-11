import {
  KBD_HEIGHT_DEFAULT,
  KBD_HEIGHT_MAX,
  KBD_HEIGHT_MIN,
  seedEntriesFor
} from './constants';
import type { GameMode, LeaderboardEntry, League, True4MCheckpoint } from './types';

const LS_NICKNAME = 'subq_invaders_nickname_v1';
const LS_API_KEY = 'subq_invaders_apikey_v1';
const LS_KBD_HEIGHT = 'subq_invaders_kbd_height_v1';
const LS_GAME_MODE = 'subq_invaders_game_mode_v1';
const LS_CHECKPOINT = 'subq_invaders_true4m_save_v1';
const LS_SNAP_ENABLED = 'subq_invaders_snap_enabled';
const LS_LEADERBOARD_PREFIX = 'subq_invaders_lb_v1_';

function storage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function safeGet(key: string): string | null {
  try {
    return storage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    storage()?.setItem(key, value);
  } catch {
    /* storage full / private mode — ignore */
  }
}

function safeRemove(key: string): void {
  try {
    storage()?.removeItem(key);
  } catch {
    /* ignore */
  }
}

function safeJson<T>(key: string): T | null {
  const raw = safeGet(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Pilot nickname
// ---------------------------------------------------------------------------

export function getNickname(): string {
  return safeGet(LS_NICKNAME) ?? '';
}

export function setNickname(nick: string): void {
  safeSet(LS_NICKNAME, nick.trim().toUpperCase().slice(0, 12));
}

export function clearNickname(): void {
  safeRemove(LS_NICKNAME);
}

// ---------------------------------------------------------------------------
// SubQ API key (stored locally only, never leaves the device except to api.subq.ai)
// ---------------------------------------------------------------------------

export function getApiKey(): string {
  return safeGet(LS_API_KEY) ?? '';
}

export function setApiKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) safeSet(LS_API_KEY, trimmed);
  else safeRemove(LS_API_KEY);
}

export function clearApiKey(): void {
  safeRemove(LS_API_KEY);
}

// ---------------------------------------------------------------------------
// Docked keyboard height calibration (140–340px)
// ---------------------------------------------------------------------------

export function getKbdHeight(): number {
  const raw = safeGet(LS_KBD_HEIGHT);
  const n = raw ? parseInt(raw, 10) : NaN;
  if (!Number.isFinite(n)) return KBD_HEIGHT_DEFAULT;
  return Math.max(KBD_HEIGHT_MIN, Math.min(KBD_HEIGHT_MAX, n));
}

export function setKbdHeight(px: number): void {
  if (!Number.isFinite(px)) return;
  safeSet(LS_KBD_HEIGHT, String(Math.max(KBD_HEIGHT_MIN, Math.min(KBD_HEIGHT_MAX, Math.round(px)))));
}

// ---------------------------------------------------------------------------
// Game mode
// ---------------------------------------------------------------------------

export function getGameMode(): GameMode {
  return safeGet(LS_GAME_MODE) === 'true4m' ? 'true4m' : 'lite';
}

export function setGameMode(mode: GameMode): void {
  safeSet(LS_GAME_MODE, mode);
}

// ---------------------------------------------------------------------------
// Snap toggle (defaults to OFF — Snap judging is opt-in)
// ---------------------------------------------------------------------------

export function loadSnapEnabled(): boolean {
  return safeGet(LS_SNAP_ENABLED) === '1';
}

export function saveSnapEnabled(enabled: boolean): void {
  safeSet(LS_SNAP_ENABLED, enabled ? '1' : '0');
}

// ---------------------------------------------------------------------------
// TRUE 4M persistent checkpoint
// ---------------------------------------------------------------------------

export function saveCheckpoint(cp: Omit<True4MCheckpoint, 'version' | 'savedAt'>): void {
  const full: True4MCheckpoint = { ...cp, version: 1, savedAt: Date.now() };
  safeSet(LS_CHECKPOINT, JSON.stringify(full));
}

export function loadCheckpoint(): True4MCheckpoint | null {
  const cp = safeJson<True4MCheckpoint>(LS_CHECKPOINT);
  if (!cp || cp.version !== 1) return null;
  return cp;
}

export function clearCheckpoint(): void {
  safeRemove(LS_CHECKPOINT);
}

// ---------------------------------------------------------------------------
// Local leaderboard (separated by league PC/MOBILE and mode lite/true4m)
// ---------------------------------------------------------------------------

function leaderboardKey(league: League, mode: GameMode): string {
  return `${LS_LEADERBOARD_PREFIX}${league}_${mode}`;
}

export function getLocalLeaderboardEntries(league: League, mode: GameMode): LeaderboardEntry[] {
  const list = safeJson<LeaderboardEntry[]>(leaderboardKey(league, mode));
  if (!Array.isArray(list)) return [];
  return list.filter(
    (e) =>
      e &&
      typeof e.name === 'string' &&
      typeof e.time === 'number' &&
      typeof e.rank === 'string' &&
      e.league === league &&
      e.mode === mode
  );
}

/**
 * Combined board: built-in seed entries + locally stored entries,
 * sorted by clear time ascending, `me` flags preserved.
 */
export function listLeaderboard(league: League, mode: GameMode): LeaderboardEntry[] {
  const combined = [...seedEntriesFor(league, mode), ...getLocalLeaderboardEntries(league, mode)];
  return combined.sort((a, b) => a.time - b.time);
}

export function addLeaderboardEntry(entry: LeaderboardEntry): LeaderboardEntry[] {
  const existing = getLocalLeaderboardEntries(entry.league, entry.mode);
  const next = [...existing, entry]
    .sort((a, b) => a.time - b.time)
    .slice(0, 50);
  safeSet(leaderboardKey(entry.league, entry.mode), JSON.stringify(next));
  return next;
}

export function clearLocalLeaderboard(league: League, mode: GameMode): void {
  safeRemove(leaderboardKey(league, mode));
}
