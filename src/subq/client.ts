import type {
  BossId,
  GameMode,
  KeyVerificationResult,
  SavantVerdict,
  SnapEvaluation
} from '../game/types';

// ---------------------------------------------------------------------------
// Black-box payload sent to SubQ Savant at the end of a run
// ---------------------------------------------------------------------------

export interface BlackBoxPayload {
  mode: GameMode;
  nickname: string;
  runTime: number;
  tokens: number;
  realTokens: number;
  wave: number;
  bossesDefeated: BossId[];
  peakRank: string;
  hp: number;
  drones: number;
  railLevel: number;
  shards: number;
  typedWords: string[];
  typedWordsSample?: string[];
  combatLog: string[];
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Base URL (test-overridable via window.__SUBQ_API_BASE__)
// ---------------------------------------------------------------------------

export function getApiBaseUrl(): string {
  const override =
    typeof window !== 'undefined'
      ? (window as unknown as { __SUBQ_API_BASE__?: string }).__SUBQ_API_BASE__
      : undefined;
  if (typeof override === 'string' && override.trim().length > 0) {
    return override.trim().replace(/\/+$/, '');
  }
  return 'https://api.subq.ai/v1';
}

const FETCH_TIMEOUT_MS = 15_000;
const SAVANT_TIMEOUT_MS = 30_000;

async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<{ ok: boolean; status: number; json: unknown; latencyMs: number }> {
  const start = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { ok: res.ok, status: res.status, json, latencyMs: Date.now() - start };
  } finally {
    clearTimeout(timer);
  }
}

function networkErrorResult(err: unknown, latencyMs: number): {
  ok: boolean;
  status: number;
  json: unknown;
  latencyMs: number;
} {
  void err;
  return { ok: false, status: 0, json: null, latencyMs };
}

// ---------------------------------------------------------------------------
// 1. Key verification — GET /v1/models
// ---------------------------------------------------------------------------

export async function verifySubQKey(apiKey: string): Promise<KeyVerificationResult> {
  const start = Date.now();
  const key = apiKey.trim();
  if (!key) {
    return {
      ok: false,
      status: 'invalid-key',
      httpStatus: null,
      snapAvailable: false,
      savantAvailable: false,
      models: [],
      message: 'No API key provided.',
      latencyMs: 0
    };
  }

  let res: { ok: boolean; status: number; json: unknown; latencyMs: number };
  try {
    res = await fetchJson(
      `${getApiBaseUrl()}/models`,
      {
        method: 'GET',
        headers: { Authorization: `Bearer ${key}` }
      },
      FETCH_TIMEOUT_MS
    );
  } catch (err) {
    res = networkErrorResult(err, Date.now() - start);
  }

  const latencyMs = res.latencyMs || Date.now() - start;

  if (res.status === 0) {
    return {
      ok: false,
      status: 'offline',
      httpStatus: null,
      snapAvailable: false,
      savantAvailable: false,
      models: [],
      message: 'Network error — SubQ API unreachable. Running in OFFLINE DEMO.',
      latencyMs
    };
  }

  if (res.status === 401) {
    return {
      ok: false,
      status: 'invalid-key',
      httpStatus: 401,
      snapAvailable: false,
      savantAvailable: false,
      models: [],
      message: 'INVALID KEY (401) — check your SubQ API key.',
      latencyMs
    };
  }

  if (res.status === 402 || res.status === 403) {
    return {
      ok: false,
      status: 'early-access',
      httpStatus: res.status,
      snapAvailable: false,
      savantAvailable: false,
      models: [],
      message: `EARLY ACCESS (${res.status}) — key recognized but models not enabled yet.`,
      latencyMs
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      status: 'error',
      httpStatus: res.status,
      snapAvailable: false,
      savantAvailable: false,
      models: [],
      message: `Key check failed with HTTP ${res.status}.`,
      latencyMs
    };
  }

  const data =
    res.json && typeof res.json === 'object'
      ? (res.json as { data?: unknown }).data
      : null;
  const models: string[] = Array.isArray(data)
    ? data
        .map((m) =>
          m && typeof m === 'object' ? (m as { id?: unknown }).id : undefined
        )
        .filter((id): id is string => typeof id === 'string')
    : [];

  const snapAvailable = models.some((id) => id.startsWith('subq-snap'));
  const savantAvailable = models.some((id) => id.startsWith('subq-savant'));

  let status: KeyVerificationResult['status'];
  if (snapAvailable && savantAvailable) status = 'ready';
  else if (snapAvailable) status = 'snap-only';
  else if (savantAvailable) status = 'savant-only';
  else status = 'error';

  return {
    ok: true,
    status,
    httpStatus: res.status,
    snapAvailable,
    savantAvailable,
    models,
    message:
      status === 'ready'
        ? 'SUBQ LIVE — Snap + Savant ready.'
        : status === 'snap-only'
          ? 'Snap ready — Savant unavailable on this key.'
          : status === 'savant-only'
            ? 'Savant ready — Snap unavailable on this key.'
            : 'Key valid, but no SubQ models found on this account.',
    latencyMs
  };
}

// ---------------------------------------------------------------------------
// 2. SubQ Snap — POST /v1/systemone
// ---------------------------------------------------------------------------

const SNAP_MODEL = 'subq-snap-latest';

export async function evaluateWithSnap(
  apiKey: string,
  stateText: string
): Promise<SnapEvaluation> {
  const start = Date.now();
  const base: Omit<SnapEvaluation, 'latencyMs' | 'httpStatus' | 'status' | 'error' | 'raw'> = {
    ok: false,
    model: SNAP_MODEL,
    coherentNoul: null,
    qualityScore: null,
    inputTokens: 0,
    outputTokens: 0
  };

  let res: { ok: boolean; status: number; json: unknown; latencyMs: number };
  try {
    res = await fetchJson(
      `${getApiBaseUrl()}/systemone`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`
        },
        body: JSON.stringify({
          model: SNAP_MODEL,
          state: stateText,
          questions: {
            coherent: {
              type: 'noul',
              instructions:
                'Is this typed text genuine meaningful English or Russian words/phrases rather than keyboard mash, spam, or repetitive filler?',
              criteria: {
                true: 'Real meaningful words or coherent phrases in English or Russian',
                false: 'Keyboard mash, random characters, repetitive spam, or gibberish'
              }
            },
            quality: {
              type: 'score',
              instructions:
                'Rate the expressiveness and coherence of the pilot\u2019s typed transmission.',
              criteria: [
                'Spam or nonsense',
                'Simple isolated words',
                'Coherent connected phrases',
                'Creative expressive prose'
              ]
            }
          }
        })
      },
      FETCH_TIMEOUT_MS
    );
  } catch {
    // Deliberately generic error text: never echo raw fetch errors, which
    // could contain request details (and must never leak the API key).
    const latencyMs = Date.now() - start;
    return {
      ...base,
      latencyMs,
      httpStatus: 0,
      status: 'offline',
      error: 'network error',
      raw: null
    };
  }

  const latencyMs = res.latencyMs || Date.now() - start;

  if (res.status === 401 || res.status === 402 || res.status === 403) {
    return {
      ...base,
      latencyMs,
      httpStatus: res.status,
      status: 'error',
      error: `SubQ Snap rejected key (HTTP ${res.status})`,
      raw: res.json
    };
  }
  if (!res.ok) {
    return {
      ...base,
      latencyMs,
      httpStatus: res.status,
      status: 'error',
      error: `SubQ Snap HTTP ${res.status}`,
      raw: res.json
    };
  }

  const json = res.json as {
    model?: string;
    answers?: {
      coherent?: { noul?: unknown; value?: unknown };
      quality?: { score?: unknown; value?: unknown };
    };
    usage?: { input_tokens?: unknown; output_tokens?: unknown };
  } | null;

  const coherentRaw = json?.answers?.coherent?.noul ?? json?.answers?.coherent?.value;
  const qualityRaw = json?.answers?.quality?.score ?? json?.answers?.quality?.value;
  const usage = json?.usage ?? {};

  const coherentNoul = typeof coherentRaw === 'number' ? coherentRaw : null;
  const qualityScore = typeof qualityRaw === 'number' ? qualityRaw : null;
  const inputTokens = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
  const outputTokens = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;

  const ok = coherentNoul !== null || qualityScore !== null;

  return {
    ok,
    model: typeof json?.model === 'string' ? json.model : SNAP_MODEL,
    coherentNoul,
    qualityScore,
    inputTokens,
    outputTokens,
    latencyMs,
    httpStatus: res.status,
    status: ok ? 'ok' : 'error',
    error: ok ? null : 'Unparseable Snap response',
    raw: res.json
  };
}

// ---------------------------------------------------------------------------
// 3. SnapJudgeQueue — non-blocking debounced semantic judge
// ---------------------------------------------------------------------------

export interface SnapJudgeStats {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  lastNoul: number | null;
  lastQuality: number | null;
  queuedWords: number;
  status: 'idle' | 'pending' | 'inflight' | 'backoff' | 'halted';
  consecutiveFailures: number;
  backoffMs: number;
  haltedReason: string | null;
}

export interface SnapJudgeQueueOptions {
  /** Minimum ms between Snap calls (default 1800). */
  minIntervalMs?: number;
  /** Flush early once this many words accumulate (default 3). */
  maxWords?: number;
  /** Injectable clock for tests. */
  now?: () => number;
  /** Injectable evaluator for tests. */
  evaluateFn?: (apiKey: string, stateText: string) => Promise<SnapEvaluation>;
}

const HALT_STATUSES = new Set([401, 402, 403]);
const BACKOFF_STATUSES = new Set([429, 503, 529]);

export class SnapJudgeQueue {
  private readonly apiKey: string;
  private readonly minIntervalMs: number;
  private readonly maxWords: number;
  private readonly nowFn: () => number;
  private readonly evaluateFn: (apiKey: string, stateText: string) => Promise<SnapEvaluation>;

  private pendingWords: string[] = [];
  private finisherPending = false;
  private lastCallAt = 0;
  private inFlight = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private backoffUntil = 0;
  private backoffMs = 0;
  private consecutiveFailures = 0;
  private haltedReason: string | null = null;

  private requests = 0;
  private inputTokens = 0;
  private outputTokens = 0;
  private lastNoul: number | null = null;
  private lastQuality: number | null = null;
  private lastResult: SnapEvaluation | null = null;

  constructor(apiKey: string, opts: SnapJudgeQueueOptions = {}) {
    this.apiKey = apiKey;
    this.minIntervalMs = opts.minIntervalMs ?? 1800;
    this.maxWords = opts.maxWords ?? 3;
    this.nowFn = opts.now ?? (() => Date.now());
    this.evaluateFn = opts.evaluateFn ?? evaluateWithSnap;
  }

  /** Feed typed text. `sentenceFinisher` forces an immediate flush. */
  push(text: string, opts: { sentenceFinisher?: boolean } = {}): void {
    if (this.haltedReason) return;
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return;
    this.pendingWords.push(...words);
    if (opts.sentenceFinisher) this.finisherPending = true;
    this.attemptFlush();
  }

  stats(): SnapJudgeStats {
    const now = this.nowFn();
    let status: SnapJudgeStats['status'];
    if (this.haltedReason) status = 'halted';
    else if (this.inFlight) status = 'inflight';
    else if (now < this.backoffUntil) status = 'backoff';
    else if (this.pendingWords.length > 0 || this.timer !== null) status = 'pending';
    else status = 'idle';
    return {
      requests: this.requests,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      lastNoul: this.lastNoul,
      lastQuality: this.lastQuality,
      queuedWords: this.pendingWords.length,
      status,
      consecutiveFailures: this.consecutiveFailures,
      backoffMs: this.backoffMs,
      haltedReason: this.haltedReason
    };
  }

  getLastResult(): SnapEvaluation | null {
    return this.lastResult;
  }

  stop(): void {
    this.clearTimer();
    this.pendingWords = [];
    this.finisherPending = false;
  }

  // -- internals -----------------------------------------------------------

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private scheduleAt(atMs: number): void {
    this.clearTimer();
    const delay = Math.max(0, atMs - this.nowFn());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.attemptFlush();
    }, delay);
  }

  private attemptFlush(): void {
    if (this.haltedReason || this.inFlight) return;
    if (this.pendingWords.length === 0) return;

    const now = this.nowFn();
    if (now < this.backoffUntil) {
      this.scheduleAt(this.backoffUntil);
      return;
    }

    const elapsed = now - this.lastCallAt;
    const count = this.pendingWords.length;
    // Word-triggered flushes still respect a small floor so we never
    // fire sub-second bursts; sentence finishers bypass every gate.
    const wordFloor = Math.min(this.minIntervalMs, 500);
    const ready =
      this.finisherPending ||
      elapsed >= this.minIntervalMs ||
      (count >= this.maxWords && elapsed >= wordFloor);

    if (!ready) {
      this.scheduleAt(this.lastCallAt + this.minIntervalMs);
      return;
    }

    const text = this.pendingWords.join(' ').trim();
    this.pendingWords = [];
    this.finisherPending = false;
    this.clearTimer();
    this.lastCallAt = now;
    this.inFlight = true;

    this.evaluateFn(this.apiKey, text)
      .then((res) => this.handleResult(res))
      .catch(() => {
        // Generic message only — never surface raw errors (key-leak guard).
        this.handleResult({
          ok: false,
          model: 'subq-snap-latest',
          coherentNoul: null,
          qualityScore: null,
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: 0,
          httpStatus: 0,
          status: 'offline',
          error: 'network error',
          raw: null
        });
      });
  }

  private handleResult(res: SnapEvaluation): void {
    this.inFlight = false;
    this.requests++;
    this.inputTokens += res.inputTokens;
    this.outputTokens += res.outputTokens;
    if (res.coherentNoul !== null) this.lastNoul = res.coherentNoul;
    if (res.qualityScore !== null) this.lastQuality = res.qualityScore;
    this.lastResult = res;

    if (res.httpStatus !== null && HALT_STATUSES.has(res.httpStatus)) {
      this.haltedReason = `SubQ Snap halted (HTTP ${res.httpStatus})`;
      this.pendingWords = [];
      this.finisherPending = false;
      this.clearTimer();
      return;
    }

    if (res.httpStatus !== null && BACKOFF_STATUSES.has(res.httpStatus)) {
      this.consecutiveFailures++;
      this.backoffMs = Math.min(30_000, 1000 * 2 ** (this.consecutiveFailures - 1));
      this.backoffUntil = this.nowFn() + this.backoffMs;
      this.scheduleAt(this.backoffUntil);
      return;
    }

    if (res.status === 'ok') {
      this.consecutiveFailures = 0;
      this.backoffMs = 0;
      this.backoffUntil = 0;
    } else {
      this.consecutiveFailures++;
      this.backoffMs = Math.min(30_000, 1000 * 2 ** (this.consecutiveFailures - 1));
      this.backoffUntil = this.nowFn() + this.backoffMs;
      this.scheduleAt(this.backoffUntil);
    }

    // Flush whatever accumulated while the request was in flight.
    if (this.pendingWords.length > 0) this.attemptFlush();
  }
}

// ---------------------------------------------------------------------------
// 4. SubQ Savant — POST /v1/chat/completions
// ---------------------------------------------------------------------------

const SAVANT_MODEL = 'subq-savant-latest';

const SAVANT_SYSTEM_PROMPT = [
  'You are SubQ Savant, the final analyst of the CONTEXTMAXX // 4M arcade game.',
  'You receive a pilot\u2019s combat black box: run stats plus their real typed transmissions.',
  'Respond with STRICT JSON only (no markdown, no prose) in this exact shape:',
  '{"callsign":"UP TO 16 CHARS UPPERCASE","verdict":"1-2 punchy sentences citing real player words, in the player\u2019s language","highlighted_words":["w1","w2"]}'
].join(' ');

function extractJsonObject(text: string): unknown | null {
  // Strip markdown code fences first.
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Offline / error fallback verdict. Deterministic, honest, and still
 * personalized from the pilot's real typed words.
 */
export function buildFallbackVerdict(
  payload: BlackBoxPayload,
  error?: string | null
): SavantVerdict {
  const nick = (payload.nickname || 'ANON').toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  const callsign = (nick || 'ACE_PILOT').slice(0, 16);

  const words = (payload.typedWords ?? payload.typedWordsSample ?? [])
    .map((w) => String(w).trim())
    .filter(Boolean);
  const unique = [...new Set(words.map((w) => w.toLowerCase()))].slice(0, 5);

  const hasCyrillic = words.some((w) => /[\u0400-\u04FF]/.test(w));
  const highlight = unique.slice(0, 3);
  const cited = highlight.length > 0 ? highlight.join(', ') : 'typed transmissions';

  const verdict = hasCyrillic
    ? `Пилот ${callsign} удержал контекст ${payload.realTokens.toLocaleString('en-US')} реальных токенов. В эфире — «${cited}». Сигнал чистый, пилот настоящий.`
    : `Pilot ${callsign} held ${payload.realTokens.toLocaleString('en-US')} real tokens of context. The airwaves carried "${cited}". Clean signal, real pilot.`;

  return {
    callsign,
    verdict,
    highlightedWords: unique,
    model: SAVANT_MODEL,
    fallback: true,
    inputTokens: 0,
    outputTokens: 0,
    latencyMs: 0,
    error: error ?? 'offline fallback'
  };
}

export async function analyzeBlackBoxWithSavant(
  apiKey: string,
  payload: BlackBoxPayload
): Promise<SavantVerdict> {
  const start = Date.now();

  let res: { ok: boolean; status: number; json: unknown; latencyMs: number };
  try {
    res = await fetchJson(
      `${getApiBaseUrl()}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey.trim()}`
        },
        body: JSON.stringify({
          model: SAVANT_MODEL,
          messages: [
            { role: 'system', content: SAVANT_SYSTEM_PROMPT },
            { role: 'user', content: JSON.stringify(payload) }
          ],
          reasoning_effort: 'low'
          // NOTE: intentionally NO temperature and NO max_tokens —
          // SubQ Savant rejects non-default temperature and reasoning
          // tokens count toward max_tokens, so small caps yield content:null.
        })
      },
      SAVANT_TIMEOUT_MS
    );
  } catch {
    // Generic message only — never surface raw errors (key-leak guard).
    const fallback = buildFallbackVerdict(payload, 'network error');
    fallback.latencyMs = Date.now() - start;
    return fallback;
  }

  const latencyMs = res.latencyMs || Date.now() - start;

  if (!res.ok) {
    const fallback = buildFallbackVerdict(payload, `HTTP ${res.status}`);
    fallback.latencyMs = latencyMs;
    return fallback;
  }

  const json = res.json as {
    choices?: { message?: { content?: unknown } }[];
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
  } | null;

  // Read ONLY choices[0].message.content — never message.reasoning.
  const content = json?.choices?.[0]?.message?.content;
  const contentStr = typeof content === 'string' ? content : '';

  const parsed = contentStr ? extractJsonObject(contentStr) : null;
  const obj =
    parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;

  const callsignRaw = typeof obj?.callsign === 'string' ? obj.callsign : '';
  const verdictRaw = typeof obj?.verdict === 'string' ? obj.verdict : '';
  const wordsRaw = obj?.highlighted_words;

  if (!callsignRaw || !verdictRaw) {
    const fallback = buildFallbackVerdict(payload, 'unparseable Savant response');
    fallback.latencyMs = latencyMs;
    return fallback;
  }

  const highlightedWords = Array.isArray(wordsRaw)
    ? wordsRaw.filter((w): w is string => typeof w === 'string').slice(0, 8)
    : [];

  const usage = json?.usage ?? {};
  const inputTokens =
    typeof usage.prompt_tokens === 'number'
      ? usage.prompt_tokens
      : typeof usage.total_tokens === 'number'
        ? usage.total_tokens
        : 0;
  const outputTokens =
    typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0;

  return {
    callsign: callsignRaw.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 16) || 'ACE_PILOT',
    verdict: verdictRaw,
    highlightedWords,
    model: SAVANT_MODEL,
    fallback: false,
    inputTokens,
    outputTokens,
    latencyMs,
    error: null
  };
}
