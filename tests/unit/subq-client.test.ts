import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeBlackBoxWithSavant,
  buildFallbackVerdict,
  buildSimulatedHarnessWave,
  evaluateWithSnap,
  getApiBaseUrl,
  requestNextWaveFromHarness,
  SnapJudgeQueue,
  verifySubQKey,
  type BlackBoxPayload,
  type HarnessWaveRequest
} from '../../src/subq/client';
import type { SnapEvaluation } from '../../src/game/types';

// ---------------------------------------------------------------------------
// fetch mock helpers
// ---------------------------------------------------------------------------

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body)
  };
}

function makePayload(overrides: Partial<BlackBoxPayload> = {}): BlackBoxPayload {
  return {
    mode: 'lite',
    nickname: 'ACE_PILOT',
    runTime: 184.2,
    tokens: 4_000_000,
    realTokens: 152_300,
    wave: 42,
    bossesDefeated: ['sol', 'opus'],
    peakRank: 'SSS',
    hp: 3,
    drones: 3,
    railLevel: 5,
    shards: 1200,
    typedWords: ['hello', 'world', 'context', 'машина'],
    combatLog: ['boss sol down', 'wave 42 cleared'],
    ...overrides
  };
}

function snapOk(noul = 0.9, score = 2.5): SnapEvaluation {
  return {
    ok: true,
    model: 'subq-snap-latest',
    coherentNoul: noul,
    qualityScore: score,
    inputTokens: 42,
    outputTokens: 0,
    latencyMs: 5,
    httpStatus: 200,
    status: 'ok',
    error: null,
    raw: null
  };
}

describe('getApiBaseUrl', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
    vi.unstubAllGlobals();
  });

  it('defaults to https://api.subq.ai/v1', () => {
    expect(getApiBaseUrl()).toBe('https://api.subq.ai/v1');
  });

  it('honors window.__SUBQ_API_BASE__ override', () => {
    (globalThis as { window?: unknown }).window = {
      __SUBQ_API_BASE__: 'http://localhost:9999/v1/'
    };
    expect(getApiBaseUrl()).toBe('http://localhost:9999/v1');
  });
});

describe('verifySubQKey', () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it('returns invalid-key for empty key without calling fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await verifySubQKey('   ');
    expect(res.status).toBe('invalid-key');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('detects both snap and savant models -> ready', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(200, {
          object: 'list',
          data: [{ id: 'subq-savant-1.4' }, { id: 'subq-snap-1.3' }, { id: 'gpt-4o' }]
        })
      )
    );
    const res = await verifySubQKey('sk-test');
    expect(res.ok).toBe(true);
    expect(res.status).toBe('ready');
    expect(res.snapAvailable).toBe(true);
    expect(res.savantAvailable).toBe(true);
    expect(res.models).toContain('subq-snap-1.3');
  });

  it('detects snap-only availability', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(200, { data: [{ id: 'subq-snap-1.3' }] }))
    );
    const res = await verifySubQKey('sk-test');
    expect(res.status).toBe('snap-only');
    expect(res.snapAvailable).toBe(true);
    expect(res.savantAvailable).toBe(false);
  });

  it('maps 401 -> invalid-key', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(401, { error: 'bad key' })));
    const res = await verifySubQKey('sk-bad');
    expect(res.status).toBe('invalid-key');
    expect(res.httpStatus).toBe(401);
    expect(res.ok).toBe(false);
  });

  it('maps 403 -> early-access', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(403, { error: 'early access' })));
    const res = await verifySubQKey('sk-early');
    expect(res.status).toBe('early-access');
    expect(res.httpStatus).toBe(403);
  });

  it('maps network failure -> offline', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Promise.reject(new Error('ECONNREFUSED'))));
    const res = await verifySubQKey('sk-x');
    expect(res.status).toBe('offline');
    expect(res.ok).toBe(false);
  });

  it('sends Bearer token to /models', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(200, { data: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await verifySubQKey('sk-secret');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.subq.ai/v1/models');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-secret');
  });
});

describe('evaluateWithSnap', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts systemone payload and parses noul + score + usage', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, {
        model: 'subq-snap-latest',
        answers: {
          coherent: { type: 'noul', noul: 0.91 },
          quality: { type: 'score', score: 2.7 }
        },
        usage: { input_tokens: 57, output_tokens: 0 }
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await evaluateWithSnap('sk-test', 'hello world this is coherent');
    expect(res.ok).toBe(true);
    expect(res.coherentNoul).toBeCloseTo(0.91);
    expect(res.qualityScore).toBeCloseTo(2.7);
    expect(res.inputTokens).toBe(57);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.subq.ai/v1/systemone');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      state: string;
      questions: { coherent: { type: string }; quality: { type: string } };
    };
    expect(body.model).toBe('subq-snap-latest');
    expect(body.state).toContain('coherent');
    expect(body.questions.coherent.type).toBe('noul');
    expect(body.questions.quality.type).toBe('score');
  });

  it('returns error result on 401', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(401, {})));
    const res = await evaluateWithSnap('sk-bad', 'text');
    expect(res.ok).toBe(false);
    expect(res.httpStatus).toBe(401);
    expect(res.status).toBe('error');
  });

  it('returns offline result on network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Promise.reject(new Error('down'))));
    const res = await evaluateWithSnap('sk-x', 'text');
    expect(res.status).toBe('offline');
    expect(res.httpStatus).toBe(0);
  });
});

describe('SnapJudgeQueue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('batches words and flushes after min interval', async () => {
    let t = 1_000;
    const evaluateFn = vi.fn(async (_key: string, _text: string) => snapOk());
    const q = new SnapJudgeQueue('sk', {
      minIntervalMs: 1800,
      maxWords: 3,
      now: () => t,
      evaluateFn
    });

    q.push('hello world'); // 2 words < 3, no finisher -> waits
    expect(evaluateFn).not.toHaveBeenCalled();
    expect(q.stats().status).toBe('pending');

    t += 1900; // past min interval
    await vi.advanceTimersByTimeAsync(1900);
    expect(evaluateFn).toHaveBeenCalledTimes(1);
    expect(evaluateFn.mock.calls[0][1]).toBe('hello world');

    // let the resolved promise settle
    await Promise.resolve();
    await Promise.resolve();
    expect(q.stats().requests).toBe(1);
    expect(q.stats().inputTokens).toBe(42);
    expect(q.stats().lastNoul).toBeCloseTo(0.9);
  });

  it('flushes immediately on sentence finisher', async () => {
    let t = 5_000;
    const evaluateFn = vi.fn(async (_key: string, _text: string) => snapOk());
    const q = new SnapJudgeQueue('sk', {
      minIntervalMs: 60_000,
      maxWords: 99,
      now: () => t,
      evaluateFn
    });

    q.push('done.', { sentenceFinisher: true });
    expect(evaluateFn).toHaveBeenCalledTimes(1);
    expect(evaluateFn.mock.calls[0][1]).toBe('done.');
  });

  it('flushes early once maxWords accumulate (with floor)', async () => {
    let t = 1_000; // < minInterval(1800) but > 500ms word floor
    const evaluateFn = vi.fn(async (_key: string, _text: string) => snapOk());
    const q = new SnapJudgeQueue('sk', {
      minIntervalMs: 1800,
      maxWords: 3,
      now: () => t,
      evaluateFn
    });

    q.push('one two'); // 2 words, not due yet
    expect(evaluateFn).not.toHaveBeenCalled();
    q.push('three'); // 3 words total, elapsed 1000ms >= 500ms floor -> flush
    expect(evaluateFn).toHaveBeenCalledTimes(1);
    expect(evaluateFn.mock.calls[0][1]).toBe('one two three');
  });

  it('never exceeds 1 in-flight request', async () => {
    let t = 20_000;
    let resolveFirst!: (v: SnapEvaluation) => void;
    const evaluateFn = vi.fn(
      () =>
        new Promise<SnapEvaluation>((res) => {
          resolveFirst = res;
        })
    );
    const q = new SnapJudgeQueue('sk', {
      minIntervalMs: 100,
      maxWords: 1,
      now: () => t,
      evaluateFn
    });

    q.push('first');
    expect(evaluateFn).toHaveBeenCalledTimes(1);

    t += 500;
    q.push('second third'); // accumulates while in-flight
    await vi.advanceTimersByTimeAsync(0);
    expect(evaluateFn).toHaveBeenCalledTimes(1); // still only 1

    resolveFirst(snapOk());
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(200);
    // after settle, pending words flush on next attempt
    expect(q.stats().requests).toBeGreaterThanOrEqual(1);
  });

  it('backs off exponentially on 429 then recovers', async () => {
    let t = 30_000;
    let calls = 0;
    const evaluateFn = vi.fn(async (): Promise<SnapEvaluation> => {
      calls++;
      if (calls === 1) {
        return { ...snapOk(), ok: false, httpStatus: 429, status: 'error', error: 'rate limited' };
      }
      return snapOk();
    });
    const q = new SnapJudgeQueue('sk', {
      minIntervalMs: 100,
      maxWords: 1,
      now: () => t,
      evaluateFn
    });

    q.push('hello');
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);

    let st = q.stats();
    expect(st.consecutiveFailures).toBe(1);
    expect(st.backoffMs).toBe(1000);
    expect(['backoff', 'pending', 'idle']).toContain(st.status);

    // during backoff, pushes do not fire immediately
    t += 500;
    q.push('world');
    await vi.advanceTimersByTimeAsync(0);
    expect(evaluateFn).toHaveBeenCalledTimes(1);

    // after backoff expires and a push arrives, it retries
    t += 600; // total 1100 > backoffUntil(31000)
    q.push('again');
    await vi.advanceTimersByTimeAsync(0);
    expect(evaluateFn).toHaveBeenCalledTimes(2);
  });

  it('halts cleanly on 401 and ignores further pushes', async () => {
    let t = 40_000;
    const evaluateFn = vi.fn(
      async (): Promise<SnapEvaluation> => ({
        ...snapOk(),
        ok: false,
        httpStatus: 401,
        status: 'error',
        error: 'unauthorized'
      })
    );
    const q = new SnapJudgeQueue('sk', {
      minIntervalMs: 100,
      maxWords: 1,
      now: () => t,
      evaluateFn
    });

    q.push('hello');
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);

    const st = q.stats();
    expect(st.status).toBe('halted');
    expect(st.haltedReason).toContain('401');

    t += 10_000;
    q.push('more words here');
    q.push('even more', { sentenceFinisher: true });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(evaluateFn).toHaveBeenCalledTimes(1); // never retried
  });
});

describe('analyzeBlackBoxWithSavant', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('parses strict JSON verdict from message.content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse(200, {
          choices: [
            {
              message: {
                content:
                  '```json\n{"callsign":"NEO_RIDER","verdict":"Pilot held the line with real words.","highlighted_words":["hello","world"]}\n```'
              }
            }
          ],
          usage: { prompt_tokens: 1234, completion_tokens: 56 }
        })
      )
    );

    const res = await analyzeBlackBoxWithSavant('sk-test', makePayload());
    expect(res.fallback).toBe(false);
    expect(res.callsign).toBe('NEO_RIDER');
    expect(res.verdict).toContain('held the line');
    expect(res.highlightedWords).toEqual(['hello', 'world']);
    expect(res.inputTokens).toBe(1234);
    expect(res.outputTokens).toBe(56);
  });

  it('sends reasoning_effort low and NO temperature / max_tokens', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse(200, {
        choices: [{ message: { content: '{"callsign":"X","verdict":"v","highlighted_words":[]}' } }],
        usage: {}
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    await analyzeBlackBoxWithSavant('sk-test', makePayload());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.model).toBe('subq-savant-latest');
    expect(body.reasoning_effort).toBe('low');
    expect('temperature' in body).toBe(false);
    expect('max_tokens' in body).toBe(false);
  });

  it('falls back cleanly when content is null', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse(200, {
          choices: [{ message: { content: null, reasoning: '...' } }],
          usage: {}
        })
      )
    );
    const res = await analyzeBlackBoxWithSavant('sk-test', makePayload());
    expect(res.fallback).toBe(true);
    expect(res.callsign.length).toBeGreaterThan(0);
    expect(res.callsign.length).toBeLessThanOrEqual(16);
    expect(res.verdict.length).toBeGreaterThan(0);
  });

  it('falls back on HTTP errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => jsonResponse(500, { error: 'boom' })));
    const res = await analyzeBlackBoxWithSavant('sk-test', makePayload());
    expect(res.fallback).toBe(true);
    expect(res.error).toContain('500');
  });

  it('falls back on non-JSON content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse(200, { choices: [{ message: { content: 'I cannot comply' } }], usage: {} })
      )
    );
    const res = await analyzeBlackBoxWithSavant('sk-test', makePayload());
    expect(res.fallback).toBe(true);
  });
});

describe('API key hygiene', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('never leaks the API key into error results on network failure', async () => {
    const secret = 'subq_SUPER_SECRET_KEY_123';
    const boom = new Error(`fetch failed for Bearer ${secret}`);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(boom)));

      const verified = await verifySubQKey(secret);
      expect(JSON.stringify(verified)).not.toContain(secret);

      const snapped = await evaluateWithSnap(secret, 'hello world');
      expect(JSON.stringify(snapped)).not.toContain(secret);
      expect(snapped.error).toBe('network error');

      const savant = await analyzeBlackBoxWithSavant(secret, makePayload());
      expect(JSON.stringify(savant)).not.toContain(secret);
      expect(savant.error).toBe('network error');

      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

describe('buildFallbackVerdict', () => {
  it('produces callsign <=16 chars uppercase from nickname', () => {
    const v = buildFallbackVerdict(makePayload({ nickname: 'ace_pilot_xx' }));
    expect(v.callsign).toBe('ACE_PILOT_XX'.slice(0, 16));
    expect(v.callsign).toBe(v.callsign.toUpperCase());
    expect(v.fallback).toBe(true);
  });

  it('cites real typed words in highlighted_words', () => {
    const v = buildFallbackVerdict(makePayload({ typedWords: ['alpha', 'beta', 'gamma'] }));
    expect(v.highlightedWords).toContain('alpha');
    expect(v.verdict).toContain('alpha');
  });

  it('uses Russian verdict when typed words contain cyrillic', () => {
    const v = buildFallbackVerdict(makePayload({ typedWords: ['машина', 'контекст'] }));
    expect(v.verdict).toMatch(/[А-Яа-я]/);
  });
});

// ---------------------------------------------------------------------------
// SubQ Harness wave opponent
// ---------------------------------------------------------------------------

function makeHarnessReq(overrides: Partial<HarnessWaveRequest> = {}): HarnessWaveRequest {
  return {
    waveNumber: 4,
    nextWaveNumber: 5,
    mode: 'lite',
    lang: 'en',
    nickname: 'NEO_RIDER',
    waveWords: ['hello', 'context', 'overdrive'],
    duplicatedSpecWords: ['flux', 'nova'],
    enemiesKilled: 17,
    currentTokens: 152_300,
    targetTokens: 4_000_000,
    recentHistorySummary: 'cleared waves 1-4, boss sol defeated',
    ...overrides
  };
}

function harnessChatResponse(content: string, status = 200) {
  return jsonResponse(status, {
    choices: [{ message: { content } }],
    usage: { prompt_tokens: 321, completion_tokens: 45 }
  });
}

describe('buildSimulatedHarnessWave', () => {
  it('produces a valid offline response quoting a real player word', () => {
    const res = buildSimulatedHarnessWave(makeHarnessReq());
    expect(res.source).toBe('harness-sim');
    expect(['phalanx', 'pincer', 'swarm', 'fortress', 'chevron']).toContain(res.formation);
    expect(res.speedBonus).toBeGreaterThanOrEqual(1.0);
    expect(res.speedBonus).toBeLessThanOrEqual(1.25);
    expect(res.specialWords.length).toBeGreaterThan(0);
    // taunt must quote one of the player's actual words
    const pool = ['hello', 'context', 'overdrive', 'flux', 'nova'];
    expect(pool.some((w) => res.taunt.toLowerCase().includes(w))).toBe(true);
    expect(res.waveNumber).toBe(4);
  });

  it('rotates formations by wave number', () => {
    const f = (w: number) => buildSimulatedHarnessWave(makeHarnessReq({ waveNumber: w })).formation;
    expect(f(1)).not.toBe(f(8));
    expect(['phalanx', 'pincer', 'swarm', 'fortress', 'chevron']).toContain(f(10));
  });

  it('produces Russian taunts and special words when lang=ru', () => {
    const res = buildSimulatedHarnessWave(
      makeHarnessReq({ lang: 'ru', waveWords: ['привет', 'контекст'], duplicatedSpecWords: [] })
    );
    expect(res.taunt).toMatch(/[А-Яа-яЁё]/);
    expect(res.specialWords.some((w) => /[А-Яа-яЁё]/.test(w))).toBe(true);
  });

  it('never contains an API key (has no key input at all)', () => {
    const res = buildSimulatedHarnessWave(makeHarnessReq());
    expect(JSON.stringify(res)).not.toContain('sk-');
  });
});

describe('requestNextWaveFromHarness', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('returns simulated wave immediately when apiKey is empty (no fetch)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const res = await requestNextWaveFromHarness('   ', makeHarnessReq());
    expect(res.source).toBe('harness-sim');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('parses live 200 JSON into savant-live response', async () => {
    const fetchMock = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) =>
      harnessChatResponse(
        '{"taunt":"Your word \\"overdrive\\" is already logged, pilot.","formation":"pincer","special_words":["VOID","RIFT"],"speed_bonus":1.15}'
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await requestNextWaveFromHarness('sk-live', makeHarnessReq());
    expect(res.source).toBe('savant-live');
    expect(res.formation).toBe('pincer');
    expect(res.specialWords).toEqual(['VOID', 'RIFT']);
    expect(res.speedBonus).toBeCloseTo(1.15);
    expect(res.taunt).toContain('overdrive');
    expect(res.inputTokens).toBe(321);
    expect(res.outputTokens).toBe(45);
    expect(res.waveNumber).toBe(4);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.subq.ai/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer sk-live');
  });

  it('parses fenced ```json code-fence responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) =>
        harnessChatResponse(
          '```json\n{"taunt":"Fence test taunt.","formation":"fortress","special_words":["NOVA"],"speed_bonus":1.05}\n```'
        )
      )
    );
    const res = await requestNextWaveFromHarness('sk-x', makeHarnessReq());
    expect(res.source).toBe('savant-live');
    expect(res.formation).toBe('fortress');
    expect(res.speedBonus).toBeCloseTo(1.05);
  });

  it('sends reasoning_effort low and NO temperature / max_tokens', async () => {
    const fetchMock = vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) =>
      harnessChatResponse('{"taunt":"t","formation":"swarm","special_words":[],"speed_bonus":1.0}')
    );
    vi.stubGlobal('fetch', fetchMock);

    await requestNextWaveFromHarness('sk-x', makeHarnessReq());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body.model).toBe('subq-savant-latest');
    expect(body.reasoning_effort).toBe('low');
    expect('temperature' in body).toBe(false);
    expect('max_tokens' in body).toBe(false);
    const userMsg = (body.messages as { role: string; content: string }[])[1];
    expect(userMsg.content).toContain('overdrive'); // duplicated spec words in transcript
    expect(userMsg.content).toContain('flux');
  });

  it('clamps out-of-range speed_bonus and rejects invalid formation', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) =>
        harnessChatResponse('{"taunt":"clamp me","formation":"phalanx","special_words":[],"speed_bonus":9.9}')
      )
    );
    const res = await requestNextWaveFromHarness('sk-x', makeHarnessReq());
    expect(res.source).toBe('savant-live');
    expect(res.speedBonus).toBeLessThanOrEqual(1.3);
    expect(res.speedBonus).toBeGreaterThanOrEqual(0.95);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) =>
        harnessChatResponse('{"taunt":"bad form","formation":"banana","special_words":[],"speed_bonus":1.1}')
      )
    );
    const res2 = await requestNextWaveFromHarness('sk-x', makeHarnessReq());
    expect(res2.source).toBe('harness-sim'); // invalid formation -> graceful fallback
  });

  it('falls back to sim on 403 without leaking the API key', async () => {
    const secret = 'subq_HARNESS_SECRET_999';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) => jsonResponse(403, { error: 'forbidden' }))
    );
    const res = await requestNextWaveFromHarness(secret, makeHarnessReq());
    expect(res.source).toBe('harness-sim');
    expect(res.formation).toBeTruthy();
    expect(JSON.stringify(res)).not.toContain(secret);
  });

  it('falls back to sim on 401', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) => jsonResponse(401, {}))
    );
    const res = await requestNextWaveFromHarness('sk-bad', makeHarnessReq());
    expect(res.source).toBe('harness-sim');
  });

  it('falls back to sim on network error', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('ECONNREFUSED'))));
    const res = await requestNextWaveFromHarness('sk-x', makeHarnessReq());
    expect(res.source).toBe('harness-sim');
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('falls back to sim when the request times out (6500ms abort)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_i: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'))
          );
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const p = requestNextWaveFromHarness('sk-x', makeHarnessReq());
    await vi.advanceTimersByTimeAsync(6_600);
    const res = await p;
    expect(res.source).toBe('harness-sim');
  });

  it('falls back to sim on unparseable / empty content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_i: RequestInfo | URL, _init?: RequestInit) =>
        harnessChatResponse('I cannot comply with that request.')
      )
    );
    const res = await requestNextWaveFromHarness('sk-x', makeHarnessReq());
    expect(res.source).toBe('harness-sim');
  });

  it('never leaks the API key into any result path', async () => {
    const secret = 'subq_LEAK_CHECK_ABC';
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error(`Bearer ${secret} failed`))));
      const res = await requestNextWaveFromHarness(secret, makeHarnessReq());
      expect(JSON.stringify(res)).not.toContain(secret);
      expect(logSpy).not.toHaveBeenCalled();
      expect(errSpy).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});
