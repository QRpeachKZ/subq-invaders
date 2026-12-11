import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// SUBQ // INVADERS — full E2E suite (Stage 4)
// Covers: hangar/setup, LITE gameplay + live Snap, TRUE 4M marathon rules,
// all 3 boss fights + <=120s ceiling, endgame Savant/certificate flow,
// mobile docked keyboard, and visual screenshot capture.
// Every test asserts ZERO console errors and ZERO uncaught pageerrors.
// ---------------------------------------------------------------------------

const SHOTS_DIR = join(process.cwd(), 'test-results', 'screenshots');
const BASE = 'http://127.0.0.1:4173';

type DebugState = {
  runMode: string;
  gameMode: string;
  tokens: number;
  realTokens: number;
  pendingRealTokens?: number;
  hp: number;
  wave: number;
  runTime: number;
  invadersCount: number;
  invadersTotal?: number;
  wordCount: number;
  lang: string;
  keyboardMode: string;
  nickname: string;
  hasApiKey: boolean;
  subqLive: boolean;
  bossesDefeated: string[];
  boss: {
    id: string;
    hp: number;
    maxHp: number;
    phase: string;
    elapsed: number;
    requiredAction: string | null;
    requiredPrompt: string;
    armedDefense: string | null;
    phaseLabel: string;
    attacksLeft: number;
    x?: number;
    y?: number;
    targetY?: number;
  } | null;
  snapStats: { requests: number; status: string } | null;
  snapNoul: number | null;
  snapQuality: number | null;
  snapBoostT: number;
  snapSpamWarnT: number;
  snapEnabled?: boolean;
  totalDuplicatedWords?: number;
  waveWordBufferLen?: number;
  harnessPending?: boolean;
  activeBossTrack?: string | null;
  savantResult: { fallback: boolean; model: string } | null;
  canvas: {
    width: number;
    height: number;
    dpr: number;
    scale?: number;
    playerX?: number;
    playerY?: number;
    dangerY?: number;
    renderedInvaders: number;
    renderedBoss: number;
    invaderMinX?: number | null;
    invaderMaxX?: number | null;
    invaderMinY?: number | null;
    invaderMaxY?: number | null;
    invaderCenterX?: number | null;
  };
  checkpoint: { realTokens: number } | null;
};

declare global {
  interface Window {
    __SUBQ_DEBUG__?: {
      getState(): DebugState;
      jumpToBoss(id: 'sol' | 'opus' | 'subq'): void;
      setTokens(n: number): void;
      triggerOutro(): void;
      triggerVictory(): void;
      triggerGameOver(): void;
      fastForwardBossTimer(sec: number): void;
      getCanvasStats(): DebugState['canvas'];
      getHarnessStats(): {
        harnessWavesCompleted: number;
        totalDuplicatedWords: number;
        waveWordBufferLen: number;
        lastDirective: { formation?: string; taunt?: string; source?: string } | null;
        harnessPending: boolean;
      };
      getAudioTrack(): string;
      clearWave(): void;
      debugSpawnDirective(
        specialWords: string[],
        formation?: 'phalanx' | 'pincer' | 'swarm' | 'fortress' | 'chevron'
      ): void;
      setSnapEnabled(v: boolean): void;
    };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function watchPage(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    // "Failed to load resource" is a network-level log line, not an app
    // error — tests deliberately mock 401/403 API responses which always
    // produce it. Real JS errors still surface via pageerror/console.error.
    if (msg.text().startsWith('Failed to load resource')) return;
    errors.push(`console.error: ${msg.text()}`);
  });
  return errors;
}

async function stubFonts(page: Page): Promise<void> {
  await page.route('**://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('**://fonts.gstatic.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'font/woff2', body: '' })
  );
}

async function gotoHangar(page: Page, query = ''): Promise<void> {
  await stubFonts(page);
  await page.goto(`/${query}`);
  await expect(page.locator('#prestartOverlay')).toBeVisible();
}

async function state(page: Page): Promise<DebugState> {
  return page.evaluate(() => {
    const s = window.__SUBQ_DEBUG__?.getState();
    if (!s) throw new Error('__SUBQ_DEBUG__ missing');
    return s as DebugState;
  });
}

async function waitForMode(page: Page, mode: string, timeout = 15_000): Promise<DebugState> {
  await expect
    .poll(async () => (await state(page)).runMode, { timeout })
    .toBe(mode);
  return state(page);
}

async function setNickname(page: Page, nick: string): Promise<void> {
  await page.fill('#setupNickname', nick);
}

async function launchViaButton(page: Page): Promise<void> {
  await page.click('#btnLaunchMission');
  await waitForMode(page, 'playing');
}

async function launchViaTypeStart(page: Page, word = 'START '): Promise<void> {
  await page.locator('#wordInput').pressSequentially(word);
  await waitForMode(page, 'playing');
}

/** Type a word into #wordInput and submit with Space (real keystrokes only —
 *  never page.fill, which would trip TRUE 4M anti-paste bulk detection). */
async function typeWord(page: Page, word: string, submit: 'space' | 'enter' | 'dot' = 'space'): Promise<void> {
  const input = page.locator('#wordInput');
  await input.click();
  await input.pressSequentially(word);
  if (submit === 'space') await input.press(' ');
  else if (submit === 'enter') await input.press('Enter');
  else await input.press('.');
}

/**
 * Regression guard for the canvas-coordinate reset bug: after launch /
 * resume, engine state.width/height MUST match the live playfield, the
 * player ship must sit strictly inside the canvas, and invaders (or the
 * boss) must be centered inside the visible viewport — never spawned
 * around a hardcoded 800x480 origin.
 */
async function expectLivePlayfield(page: Page): Promise<DebugState> {
  const s = await state(page);
  const dims = await page.evaluate(() => {
    const pf = document.getElementById('playfieldWrap')!.getBoundingClientRect();
    const c = document.getElementById('gameCanvas') as HTMLCanvasElement;
    const cr = c.getBoundingClientRect();
    return { pfW: pf.width, pfH: pf.height, cw: cr.width, ch: cr.height };
  });
  const cv = s.canvas;
  expect(Math.abs(cv.width - dims.pfW), 'state.width must match playfield width').toBeLessThanOrEqual(2);
  expect(Math.abs(cv.height - dims.pfH), 'state.height must match playfield height').toBeLessThanOrEqual(2);
  expect(Math.abs(dims.cw - dims.pfW), 'canvas CSS width must fill playfield').toBeLessThanOrEqual(2);
  expect(Math.abs(dims.ch - dims.pfH), 'canvas CSS height must fill playfield').toBeLessThanOrEqual(2);
  expect(cv.playerY, 'playerY must be >= 0').toBeGreaterThanOrEqual(0);
  expect(cv.playerY, 'playerY must be strictly inside [0, canvasHeight - 10]').toBeLessThanOrEqual(
    cv.height - 10
  );
  expect(cv.playerX, 'playerX must be inside the canvas').toBeGreaterThanOrEqual(0);
  expect(cv.playerX).toBeLessThanOrEqual(cv.width);
  const centerTol = Math.max(90, cv.width * 0.18);
  if (cv.invaderCenterX != null && cv.invaderMinX != null && cv.invaderMaxX != null) {
    expect(cv.invaderMinX, 'invaders must spawn inside the viewport (left)').toBeGreaterThanOrEqual(0);
    expect(cv.invaderMaxX, 'invaders must spawn inside the viewport (right)').toBeLessThanOrEqual(cv.width);
    expect(
      Math.abs(cv.invaderCenterX - cv.width / 2),
      'invader formation must be centered in the viewport'
    ).toBeLessThanOrEqual(centerTol);
  }
  if (s.boss && typeof s.boss.x === 'number') {
    expect(s.boss.x, 'boss must spawn inside the viewport').toBeGreaterThanOrEqual(0);
    expect(s.boss.x).toBeLessThanOrEqual(cv.width);
    expect(Math.abs(s.boss.x - cv.width / 2), 'boss must be centered in the viewport').toBeLessThanOrEqual(
      centerTol
    );
  }
  return s;
}

async function canvasNonBgPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.getElementById('gameCanvas') as HTMLCanvasElement | null;
    if (!c) return -1;
    const ctx = c.getContext('2d');
    if (!ctx) return -1;
    const w = c.width;
    const h = c.height;
    const data = ctx.getImageData(0, 0, w, h).data;
    const br = data[0];
    const bg = data[1];
    const bb = data[2];
    let count = 0;
    for (let i = 0; i < data.length; i += 16) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const a = data[i + 3];
      if (a > 0 && (Math.abs(r - br) > 10 || Math.abs(g - bg) > 10 || Math.abs(b - bb) > 10)) {
        count++;
      }
    }
    return count;
  });
}

// ---------------------------------------------------------------------------
// SubQ API mocks
// ---------------------------------------------------------------------------

interface MockSubqOptions {
  modelsStatus?: number;
  modelsBody?: unknown;
  snapHandler?: (body: Record<string, unknown>) => { status?: number; json: unknown };
  savantHandler?: (body: Record<string, unknown>) => { status?: number; json: unknown };
  harnessHandler?: (body: Record<string, unknown>) => { status?: number; json: unknown };
}

async function mockSubqApi(page: Page, opts: MockSubqOptions = {}): Promise<{
  snapRequests: Record<string, unknown>[];
  savantRequests: Record<string, unknown>[];
  harnessRequests: Record<string, unknown>[];
  modelsRequests: Record<string, unknown>[];
}> {
  const snapRequests: Record<string, unknown>[] = [];
  const savantRequests: Record<string, unknown>[] = [];
  const harnessRequests: Record<string, unknown>[] = [];
  const modelsRequests: Record<string, unknown>[] = [];

  await page.route('**/v1/models', (route: Route) => {
    modelsRequests.push({
      url: route.request().url(),
      authorization: route.request().headers()['authorization'] ?? ''
    });
    const status = opts.modelsStatus ?? 200;
    const body =
      opts.modelsBody ??
      (status === 200
        ? {
            object: 'list',
            data: [{ id: 'subq-snap-1.3' }, { id: 'subq-savant-1.4' }]
          }
        : { error: 'unauthorized' });
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await page.route('**/v1/systemone', (route: Route) => {
    const req = route.request();
    let body: Record<string, unknown> = {};
    try {
      body = req.postDataJSON() as Record<string, unknown>;
    } catch {
      /* ignore */
    }
    snapRequests.push(body);
    const res = opts.snapHandler
      ? opts.snapHandler(body)
      : {
          json: {
            model: 'subq-snap-latest',
            answers: {
              coherent: { type: 'noul', noul: 0.95 },
              quality: { type: 'score', score: 2.6 }
            },
            usage: { input_tokens: 24, output_tokens: 0 }
          }
        };
    route.fulfill({
      status: res.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(res.json)
    });
  });

  await page.route('**/v1/chat/completions', (route: Route) => {
    const req = route.request();
    let body: Record<string, unknown> = {};
    try {
      body = req.postDataJSON() as Record<string, unknown>;
    } catch {
      /* ignore */
    }
    // Harness wave requests carry a JSON user payload with `wave_number`;
    // Savant black-box verdicts do not. Route them to separate buckets.
    const msgs = body.messages as { role?: string; content?: unknown }[] | undefined;
    const userContent = typeof msgs?.[1]?.content === 'string' ? msgs[1].content : '';
    let isHarness = false;
    try {
      isHarness = typeof JSON.parse(userContent)?.wave_number === 'number';
    } catch {
      /* not json */
    }
    if (isHarness) {
      harnessRequests.push(body);
      const res = opts.harnessHandler
        ? opts.harnessHandler(body)
        : {
            json: {
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      taunt: 'SIM HARNESS: HOLD STILL.',
                      formation: 'phalanx',
                      special_words: ['VORTEX'],
                      speed_bonus: 1.05
                    })
                  }
                }
              ],
              usage: { prompt_tokens: 90, completion_tokens: 20, total_tokens: 110 }
            }
          };
      route.fulfill({
        status: res.status ?? 200,
        contentType: 'application/json',
        body: JSON.stringify(res.json)
      });
      return;
    }
    savantRequests.push(body);
    const res = opts.savantHandler
      ? opts.savantHandler(body)
      : {
          json: {
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    callsign: 'ACE_PILOT',
                    verdict: 'Clean signal — real pilot words all the way.',
                    highlighted_words: ['hello']
                  })
                }
              }
            ],
            usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 }
          }
        };
    route.fulfill({
      status: res.status ?? 200,
      contentType: 'application/json',
      body: JSON.stringify(res.json)
    });
  });

  return { snapRequests, savantRequests, harnessRequests, modelsRequests };
}

async function verifyKeyInHangar(page: Page, key = 'subq_test_valid_key'): Promise<void> {
  await page.fill('#setupApiKey', key);
  await page.click('#btnVerifyKey');
}

// Defense word accepted by each DefenseAction group (constants.ts).
const DEFENSE_WORDS: Record<string, string> = {
  dodge: 'dodge',
  defend: 'defend',
  counter: 'counter',
  reflect: 'reflect'
};

// Secret FX crit words (all in SECRET_BOSS_FX_WORDS), rotated to avoid the
// 3x-identical-word gibberish rule. All <=5 letters so fast typing never
// trips the native-mode AUTO-PILOT damage penalty.
const CRIT_WORDS = ['FIRE', 'ICE', 'BLAST', 'SHOCK', 'STORM', 'PURGE', 'NULL', 'BAN'];

async function waitForBossPhase(
  page: Page,
  pred: (b: NonNullable<DebugState['boss']>) => boolean,
  timeout = 20_000
): Promise<NonNullable<DebugState['boss']>> {
  let last: DebugState['boss'] = null;
  await expect
    .poll(
      async () => {
        const s = await state(page);
        last = s.boss;
        return s.boss ? pred(s.boss) : false;
      },
      { timeout, intervals: [200, 300, 500] }
    )
    .toBe(true);
  if (!last) throw new Error('boss disappeared while waiting for phase');
  return last;
}

/** Resolve ONE boss attack by typing the matching defense word. */
async function resolveOneBossAttack(page: Page): Promise<void> {
  const before = await state(page);
  const action = before.boss?.requiredAction;
  expect(action, 'boss must be attacking with a required action').toBeTruthy();
  const word = DEFENSE_WORDS[action as string];
  expect(word, `no defense word mapped for ${action}`).toBeTruthy();
  const hpBefore = before.hp;
  const attacksBefore = before.boss?.attacksLeft ?? 0;
  await typeWord(page, word);
  // Wait for the shot to resolve: attacksLeft drops, phase flips, or boss dies.
  await expect
    .poll(
      async () => {
        const s = await state(page);
        if (!s.boss) return 'dead';
        if (s.boss.phase !== 'attacking') return s.boss.phase;
        if ((s.boss.attacksLeft ?? 0) < attacksBefore) return 'resolved';
        return 'pending';
      },
      { timeout: 12_000, intervals: [200, 300, 500] }
    )
    .not.toBe('pending');
  const after = await state(page);
  expect(after.hp, 'player must take ZERO HP loss on a successful defense').toBe(hpBefore);
}

/** Fight a boss: arm every defense in the attack phase, then burn it down
 *  with secret-FX crit words during exhausted windows. */
async function defeatBossWithCrits(page: Page, bossId: string): Promise<void> {
  let critIdx = 0;
  const deadline = Date.now() + 75_000;
  while (Date.now() < deadline) {
    const s = await state(page);
    if (!s.boss) {
      expect(s.bossesDefeated).toContain(bossId);
      return;
    }
    if (s.boss.phase === 'attacking' && s.boss.requiredAction) {
      await resolveOneBossAttack(page);
      continue;
    }
    if (s.boss.phase === 'exhausted') {
      const hpBefore = s.boss.hp;
      await typeWord(page, CRIT_WORDS[critIdx % CRIT_WORDS.length], 'dot');
      critIdx++;
      // Wait for the bolt to land and HP to drop (or boss to die).
      await expect
        .poll(
          async () => {
            const cur = await state(page);
            if (!cur.boss) return 'dead';
            if (cur.boss.phase !== 'exhausted') return cur.boss.phase;
            return cur.boss.hp < hpBefore ? 'damaged' : 'pending';
          },
          { timeout: 8_000, intervals: [200, 300, 500] }
        )
        .not.toBe('pending');
      continue;
    }
    // intro / dying — just wait
    await page.waitForTimeout(300);
  }
  throw new Error(`boss ${bossId} was not defeated within the deadline`);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Stage 4 — E2E', () => {
  test('1. Hangar: nickname validation, key verify (200/401), ?debug=1 visibility', async ({
    page
  }) => {
    const errors = watchPage(page);
    const mocks = await mockSubqApi(page);

    // --- Debug pills hidden by default ---
    await gotoHangar(page);
    await expect(page.locator('#debugActions')).toBeHidden();

    // --- Desktop hangar (1280x800, native kbd): calibration block hidden
    //     in native mode and the whole card fits with zero scroll clipping ---
    await expect(page.locator('#preCalibBox')).toBeHidden();
    const cardFit = await page.evaluate(() => {
      const card = document.querySelector('.prestart-card') as HTMLElement;
      const r = card.getBoundingClientRect();
      return { bottom: r.bottom, vh: window.innerHeight, scrollH: card.scrollHeight, clientH: card.clientHeight };
    });
    expect(cardFit.bottom, 'hangar card bottom must fit within the 800px viewport').toBeLessThanOrEqual(cardFit.vh);
    expect(cardFit.scrollH, 'hangar card must not need vertical scrolling on desktop').toBeLessThanOrEqual(
      cardFit.clientH + 2
    );

    // --- Nickname validation ---
    await page.click('#btnLaunchMission');
    await expect(page.locator('#nickError')).toContainText('NICKNAME');
    await setNickname(page, 'A'); // too short
    await page.click('#btnLaunchMission');
    await expect(page.locator('#nickError')).toContainText('NICKNAME');
    await setNickname(page, 'ACE_PILOT');
    await expect(page.locator('#nickError')).toHaveText('');

    // --- Key verify: 200 OK with Snap + Savant ---
    await verifyKeyInHangar(page);
    await expect(page.locator('#keyStatusMsg')).toContainText('SUBQ LIVE', { timeout: 10_000 });
    await expect(page.locator('#chipSnapStatus')).toContainText('SNAP: LIVE');
    await expect(page.locator('#chipSavantStatus')).toContainText('SAVANT: LIVE');

    // --- Key verify: 401 invalid ---
    await page.unroute('**/v1/models');
    await page.route('**/v1/models', (route) =>
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'invalid key' })
      })
    );
    await page.fill('#setupApiKey', 'subq_bad_key');
    await page.click('#btnVerifyKey');
    await expect(page.locator('#keyStatusMsg')).toContainText('INVALID KEY', { timeout: 10_000 });
    await expect(page.locator('#chipSnapStatus')).toContainText('INVALID');
    void mocks;

    // --- ?debug=1 shows debug pills ---
    await page.goto('/?debug=1');
    await expect(page.locator('#debugActions')).toBeVisible();
    await expect(page.locator('#btnBossSol')).toBeVisible();
    await expect(page.locator('#btnBossOpus')).toBeVisible();
    await expect(page.locator('#btnBossSubq')).toBeVisible();

    expect(errors).toEqual([]);
  });

  test('2. LITE MODE: type-to-start, live canvas, tokens, Snap live, settings safety', async ({
    page
  }) => {
    const errors = watchPage(page);
    let snapMode: 'coherent' | 'spam' = 'coherent';
    const mocks = await mockSubqApi(page, {
      snapHandler: () => ({
        json: {
          model: 'subq-snap-latest',
          answers:
            snapMode === 'coherent'
              ? {
                  coherent: { type: 'noul', noul: 0.96 },
                  quality: { type: 'score', score: 2.8 }
                }
              : {
                  coherent: { type: 'noul', noul: 0.08 },
                  quality: { type: 'score', score: 0.4 }
                },
          usage: { input_tokens: 30, output_tokens: 0 }
        }
      })
    });

    await gotoHangar(page);
    await setNickname(page, 'LITE_PILOT');
    await verifyKeyInHangar(page);
    await expect(page.locator('#keyStatusMsg')).toContainText('SUBQ LIVE', { timeout: 10_000 });

    // Type-to-start with "START "
    await launchViaTypeStart(page, 'START ');

    // Canvas coordinates must match the live playfield after launch
    // (regression guard for the hardcoded 800x480 reset bug).
    await expectLivePlayfield(page);

    // Live canvas: invaders rendered + non-blank pixels
    await expect
      .poll(async () => (await state(page)).canvas.renderedInvaders, { timeout: 10_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(() => canvasNonBgPixels(page), { timeout: 10_000 })
      .toBeGreaterThan(50);

    // Shoot invaders -> tokens increase (DMC multipliers active in LITE)
    const t0 = (await state(page)).tokens;
    for (let i = 0; i < 4; i++) {
      await typeWord(page, `word${i}x`);
    }
    await expect
      .poll(async () => (await state(page)).tokens, { timeout: 20_000 })
      .toBeGreaterThan(t0);
    // DMC rank multiplier should engage after enough combo
    await expect
      .poll(async () => page.locator('#rankMult').textContent(), { timeout: 20_000 })
      .not.toBe('x1');

    // --- Snap Word Check is OFF by default: zero /v1/systemone traffic ---
    await typeWord(page, 'coherent signal', 'dot');
    await page.waitForTimeout(2500);
    expect(mocks.snapRequests.length, 'Snap OFF by default -> 0 systemone requests').toBe(0);
    const sSnapOff = await state(page);
    expect(sSnapOff.snapEnabled).toBe(false);
    await expect(page.locator('#snapStatusPill')).toContainText(/SNAP OFF|SAVANT LIVE/, {
      timeout: 5_000
    });

    // Enable Snap via the synced settings toggle -> live judge traffic resumes.
    await page.click('#btnPilotSettings');
    await expect(page.locator('#settingsOverlay')).toHaveClass(/active/);
    await expect(page.locator('#settingsSnapToggle')).not.toBeChecked();
    await page.locator('#settingsSnapToggle').check();
    await expect(page.locator('#setupSnapToggle')).toBeChecked(); // synced
    await page.click('#btnSettingsClose');
    await waitForMode(page, 'playing');
    expect((await state(page)).snapEnabled).toBe(true);

    // Live SubQ Snap calls — sentence finisher forces immediate flush
    await typeWord(page, 'coherent signal', 'dot');
    await expect
      .poll(() => mocks.snapRequests.length, { timeout: 15_000 })
      .toBeGreaterThan(0);
    const snapReq = mocks.snapRequests[0];
    expect(snapReq.model).toBe('subq-snap-latest');
    const questions = snapReq.questions as Record<string, { type?: string }>;
    expect(questions?.coherent?.type).toBe('noul');
    expect(questions?.quality?.type).toBe('score');

    // HUD pill reacts to coherent boost
    await expect(page.locator('#snapStatusPill')).toContainText('SNAP BOOST', { timeout: 10_000 });

    // Spam warning path
    snapMode = 'spam';
    await typeWord(page, 'spam spam spam', 'dot');
    await expect(page.locator('#arcadeToast')).toContainText('SNAP SPAM WARNING', {
      timeout: 15_000
    });
    await expect(page.locator('#snapStatusPill')).toContainText('SNAP SPAM', { timeout: 10_000 });

    // Settings modal pause/focus safety
    await page.click('#btnPilotSettings');
    await expect(page.locator('#settingsOverlay')).toHaveClass(/active/);
    const sMid = await state(page);
    expect(sMid.runMode).toBe('paused');
    await page.fill('#settingsNickname', 'NEWNAME');
    await page.locator('#settingsNickname').pressSequentially('2');
    const inputVal = await page.locator('#wordInput').inputValue();
    expect(inputVal).toBe(''); // focus was never stolen by #wordInput
    await page.click('#btnSettingsClose');
    await expect(page.locator('#settingsOverlay')).not.toHaveClass(/active/);
    await waitForMode(page, 'playing');

    expect(errors).toEqual([]);
  });

  test('3. TRUE 4M: REAL x1, real-token 1:1, paste block, checkpoint, game over resume', async ({
    page
  }) => {
    const errors = watchPage(page);

    await gotoHangar(page);
    await page.click('#modeCardTrue4m');
    await setNickname(page, 'MARATHON');
    await launchViaButton(page);

    const s0 = await state(page);
    expect(s0.gameMode).toBe('true4m');
    await expectLivePlayfield(page);
    await expect(page.locator('#rankMult')).toHaveText('REAL x1');
    await expect(page.locator('#modeBadge')).toContainText('TRUE 4M');

    // Real English + Russian words — tokens === realTokens === countRealTokens sum.
    // Single <=4-letter alphabetic words estimate to exactly 1 real token each.
    const wordsEn = ['cats', 'dogs', 'fish', 'bird', 'lions'.slice(0, 4)]; // all 1-token words
    const expectedReal = wordsEn.length; // 5 x 1 token
    for (const w of wordsEn) await typeWord(page, w);
    await expect
      .poll(async () => {
        const s = await state(page);
        return s.realTokens;
      }, { timeout: 10_000 })
      .toBe(expectedReal);
    let s1 = await state(page);
    expect(s1.tokens).toBe(s1.realTokens);
    expect(s1.tokens).toBe(expectedReal);

    // A longer word adds its real BPE estimate (watermelon = 2 tokens)
    await typeWord(page, 'watermelon');
    await expect
      .poll(async () => (await state(page)).realTokens, { timeout: 10_000 })
      .toBe(expectedReal + 2);
    s1 = await state(page);
    expect(s1.tokens).toBe(s1.realTokens);

    // Russian word: 'молния' (6 cyrillic) = 1 + floor((6-3)/2) = 2 tokens
    await typeWord(page, 'молния');
    await expect
      .poll(async () => (await state(page)).realTokens, { timeout: 10_000 })
      .toBe(expectedReal + 4);
    s1 = await state(page);
    expect(s1.tokens).toBe(s1.realTokens);

    // Kill an invader => shards, ZERO virtual tokens (tokens stays == realTokens)
    const beforeKill = await state(page);
    // Fire a few more words to ensure bolts kill something
    for (let i = 0; i < 6; i++) await typeWord(page, 'kite');
    await page.waitForTimeout(1200);
    const afterKill = await state(page);
    expect(afterKill.tokens).toBe(afterKill.realTokens);
    void beforeKill;

    // Paste blocking: bulk insert must be rejected with toast, no fake tokens
    const tokensBeforePaste = (await state(page)).realTokens;
    await page.evaluate(() => {
      const el = document.getElementById('wordInput') as HTMLInputElement;
      el.focus();
      el.value = 'pastedbulktext';
      el.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: 'pastedbulktext', bubbles: true }));
    });
    await expect(page.locator('#arcadeToast')).toContainText('PASTE DISABLED', { timeout: 5_000 });
    const sPaste = await state(page);
    expect(sPaste.realTokens).toBe(tokensBeforePaste);
    expect(sPaste.tokens).toBe(sPaste.realTokens);

    // Ensure >=5 words typed so checkpoint exists, then reload.
    // (Checkpoints persist every 5 accepted words, so the stored value can
    // lag the live counter — assert against what was actually persisted.)
    const cpTokens = (await state(page)).realTokens;
    expect(cpTokens).toBeGreaterThan(0);
    const lsCheckpoint = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem('subq_invaders_true4m_save_v1') || 'null')
    );
    expect(lsCheckpoint).toBeTruthy();
    const cpReal = lsCheckpoint.realTokens as number;
    expect(cpReal).toBeGreaterThan(0);
    expect(cpReal).toBeLessThanOrEqual(cpTokens);

    await page.reload();
    await expect(page.locator('#prestartOverlay')).toBeVisible();
    await expect(page.locator('#checkpointBanner')).toBeVisible({ timeout: 5_000 });
    await page.click('#btnResumeCheckpoint');
    await waitForMode(page, 'playing');
    await expectLivePlayfield(page);
    const sResumed = await state(page);
    expect(sResumed.gameMode).toBe('true4m');
    expect(sResumed.realTokens).toBe(cpReal);
    expect(sResumed.tokens).toBe(cpReal);
    expect(sResumed.hp).toBe(3);

    // Game Over in TRUE 4M -> RESUME CHECKPOINT keeps realTokens, fresh 3 HP
    await page.evaluate(() => window.__SUBQ_DEBUG__?.triggerGameOver());
    await waitForMode(page, 'gameover');
    await expect(page.locator('#btnResumeFromGameOver')).toBeVisible();
    await page.click('#btnResumeFromGameOver');
    await waitForMode(page, 'playing');
    const sAfterGo = await state(page);
    expect(sAfterGo.realTokens).toBe(cpReal);
    expect(sAfterGo.tokens).toBe(cpReal);
    expect(sAfterGo.hp).toBe(3);

    expect(errors).toEqual([]);
  });

  for (const bossId of ['sol', 'opus', 'subq'] as const) {
    test(`4.${bossId.toUpperCase()} boss fight: defense prompts + exhausted crit kill`, async ({
      page
    }) => {
      test.setTimeout(120_000);
      const errors = watchPage(page);

      await gotoHangar(page);
      await setNickname(page, `BOSS_${bossId.toUpperCase()}`);
      await launchViaButton(page);

      await page.evaluate((id) => window.__SUBQ_DEBUG__?.jumpToBoss(id), bossId);
      await waitForBossPhase(page, (b) => b.phase !== 'intro' && b.phase !== 'dead', 15_000);
      await expectLivePlayfield(page);

      const sBoss = await state(page);
      expect(sBoss.boss?.id).toBe(bossId);
      expect(sBoss.canvas.renderedBoss).toBe(1);

      // v2.0: each boss owns a distinct OST track + HUD label.
      await expect
        .poll(() => page.evaluate(() => window.__SUBQ_DEBUG__?.getAudioTrack() ?? null), {
          timeout: 5_000
        })
        .toBe(bossId);
      await expect(page.locator('#ostTrackLabel')).toHaveText(bossId.toUpperCase(), {
        timeout: 5_000
      });
      expect(sBoss.activeBossTrack).toBe(bossId);

      // Strict <=120s ceiling sanity: pacing label exists
      expect(sBoss.boss?.phaseLabel).toBeTruthy();

      await defeatBossWithCrits(page, bossId);

      const sDone = await state(page);
      expect(sDone.bossesDefeated).toContain(bossId);
      // Track returns to the waves theme after the boss dies.
      await expect
        .poll(() => page.evaluate(() => window.__SUBQ_DEBUG__?.getAudioTrack() ?? null), {
          timeout: 5_000
        })
        .toBe('waves');
      await expect(page.locator('#ostTrackLabel')).toHaveText('OST', { timeout: 5_000 });
      if (bossId === 'subq') {
        // 1.9M gate cleared — NO instant victory: run continues to 4M.
        await expect
          .poll(async () => (await state(page)).boss, { timeout: 10_000 })
          .toBeNull();
        expect((await state(page)).runMode).toBe('playing');
        // Crossing 4,000,000 after SubQ triggers the warp outro.
        await page.evaluate(() => window.__SUBQ_DEBUG__?.setTokens(4_000_000));
        await expect
          .poll(async () => (await state(page)).runMode, { timeout: 15_000 })
          .toMatch(/outro|callsign/);
      } else {
        await expect
          .poll(async () => (await state(page)).boss, { timeout: 10_000 })
          .toBeNull();
      }

      expect(errors).toEqual([]);
    });
  }

  test('4.CEILING boss hard ceiling <=120s via fastForwardBossTimer', async ({ page }) => {
    const errors = watchPage(page);

    await gotoHangar(page);
    await setNickname(page, 'CEILING');
    await launchViaButton(page);
    await page.evaluate(() => window.__SUBQ_DEBUG__?.jumpToBoss('sol'));
    await waitForBossPhase(page, (b) => b.phase === 'attacking' || b.phase === 'exhausted', 15_000);

    const ff = (sec: number) => page.evaluate((s) => window.__SUBQ_DEBUG__?.fastForwardBossTimer(s), sec);

    await ff(65);
    await waitForBossPhase(page, (b) => b.phaseLabel.includes('OVERDRIVE'), 10_000);

    await ff(30); // ~95s
    await waitForBossPhase(page, (b) => b.phaseLabel.includes('OVERLOAD'), 10_000);

    await ff(18); // ~113s
    await waitForBossPhase(
      page,
      (b) => b.phaseLabel.includes('CORE MELTDOWN') || b.phase === 'exhausted',
      10_000
    );

    await ff(8); // ~121s -> forced meltdown / death at the 120s ceiling
    await expect
      .poll(
        async () => {
          const s = await state(page);
          if (!s.boss) return 'dead';
          return s.boss.phase === 'dying' || s.boss.phase === 'dead' || s.boss.hp <= 0
            ? 'dying'
            : 'alive';
        },
        { timeout: 10_000, intervals: [200, 300, 500] }
      )
      .not.toBe('alive');

    // Boss death anim (~2s) then boss cleared / defeated recorded
    await expect
      .poll(async () => {
        const s = await state(page);
        return !s.boss || s.boss.phase === 'dead' ? true : s.bossesDefeated.includes('sol');
      }, { timeout: 15_000 })
      .toBe(true);

    const sEnd = await state(page);
    expect(sEnd.bossesDefeated).toContain('sol');

    expect(errors).toEqual([]);
  });

  test('5. Endgame: victory -> Savant live -> 1200x675 cert -> copy X post', async ({
    page,
    context
  }) => {
    const errors = watchPage(page);
    const mocks = await mockSubqApi(page);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });

    await gotoHangar(page);
    await setNickname(page, 'FINAL_BOSS');
    await verifyKeyInHangar(page);
    await expect(page.locator('#keyStatusMsg')).toContainText('SUBQ LIVE', { timeout: 10_000 });
    await launchViaButton(page);

    await page.evaluate(() => window.__SUBQ_DEBUG__?.triggerVictory());

    // Callsign overlay + live Savant decode
    await expect(page.locator('#callsignOverlay')).toHaveClass(/active/, { timeout: 10_000 });
    await expect(page.locator('#savantStatusBadge')).toContainText('SAVANT: LIVE', {
      timeout: 30_000
    });
    await expect(page.locator('#btnPrintCert')).toBeEnabled({ timeout: 15_000 });

    // Verify the Savant request shape (strict SubQ Savant API rules)
    expect(mocks.savantRequests.length).toBeGreaterThan(0);
    const savantReq = mocks.savantRequests[0];
    expect(savantReq.model).toBe('subq-savant-latest');
    expect(savantReq.reasoning_effort).toBe('low');
    const temp = savantReq.temperature;
    expect(temp === undefined || temp === 1).toBeTruthy();
    const maxTok = savantReq.max_tokens;
    expect(maxTok === undefined || (typeof maxTok === 'number' && maxTok >= 16000)).toBeTruthy();

    // Certificate modal with real 1200x675 PNG
    await page.click('#btnPrintCert');
    await expect(page.locator('#certOverlay')).toHaveClass(/active/, { timeout: 10_000 });
    const img = page.locator('#certPreviewImg');
    await expect(img).toBeVisible();
    await expect
      .poll(async () => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
        timeout: 10_000
      })
      .toBe(true);
    const dims = await img.evaluate((el: HTMLImageElement) => ({
      src: el.src.slice(0, 30),
      w: el.naturalWidth,
      h: el.naturalHeight
    }));
    expect(dims.src.startsWith('data:image/png')).toBeTruthy();
    expect(dims.w).toBe(1200);
    expect(dims.h).toBe(675);

    // Copy X Post works without error
    await page.click('#btnCopyX');
    await expect(page.locator('#arcadeToast')).toContainText('COPIED', { timeout: 5_000 });

    expect(errors).toEqual([]);
  });

  test('6. Mobile 390x844: no overflow, docked kbd, RU/EN, emoji, height calib', async ({
    browser
  }) => {
    const errors: string[] = [];
    const context = await browser.newContext({
      baseURL: BASE,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(`pageerror: ${err}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
        errors.push(`console.error: ${msg.text()}`);
      }
    });
    await stubFonts(page);

    await page.goto('/');
    await expect(page.locator('#prestartOverlay')).toBeVisible();
    await setNickname(page, 'THUMB');
    await launchViaButton(page);

    // Canvas coordinates must match the 390px playfield after launch
    // (regression guard: invaders centered, ship above the bottom edge).
    await expectLivePlayfield(page);

    // Top HUD must be fully readable at 390px: SNAP pill and PILOT / KEY
    // button inside the viewport, pill text never clipped mid-word.
    const hudFit = await page.evaluate(() => {
      const pill = document.getElementById('snapStatusPill') as HTMLElement;
      const btn = document.getElementById('btnPilotSettings') as HTMLElement;
      const pr = pill.getBoundingClientRect();
      const br = btn.getBoundingClientRect();
      return {
        vw: window.innerWidth,
        pillLeft: pr.left,
        pillRight: pr.right,
        pillScrollW: pill.scrollWidth,
        pillClientW: pill.clientWidth,
        btnLeft: br.left,
        btnRight: br.right
      };
    });
    expect(hudFit.pillLeft, 'SNAP pill must start inside the viewport').toBeGreaterThanOrEqual(0);
    expect(hudFit.pillRight, 'SNAP pill must end inside the viewport').toBeLessThanOrEqual(hudFit.vw);
    expect(hudFit.pillScrollW, 'SNAP pill text must not be clipped mid-word').toBeLessThanOrEqual(
      hudFit.pillClientW + 1
    );
    expect(hudFit.btnLeft, 'PILOT / KEY button must start inside the viewport').toBeGreaterThanOrEqual(0);
    expect(hudFit.btnRight, 'PILOT / KEY button must end inside the viewport').toBeLessThanOrEqual(hudFit.vw);

    // No horizontal overflow
    const overflow = await page.evaluate(() => ({
      docScroll: document.documentElement.scrollWidth,
      docClient: document.documentElement.clientWidth,
      bodyScroll: document.body.scrollWidth
    }));
    expect(overflow.docScroll).toBeLessThanOrEqual(overflow.docClient);
    expect(overflow.bodyScroll).toBeLessThanOrEqual(overflow.docClient);

    // Docked keyboard visible + interactive
    const kbd = page.locator('#dockedKbd');
    await expect(kbd).toHaveClass(/active/);
    await expect(kbd.locator('.subq-kbd-row .subq-kbd-key').first()).toBeVisible();
    const keyCount = await kbd.locator('.subq-kbd-row .subq-kbd-key').count();
    expect(keyCount).toBeGreaterThan(10);

    // Canvas healthy height
    const canvasH = await page.evaluate(() => {
      const c = document.getElementById('gameCanvas') as HTMLCanvasElement;
      return c.getBoundingClientRect().height;
    });
    expect(canvasH).toBeGreaterThanOrEqual(110);

    // Type via docked keys: h i -> SPACE/FIRE submits "hi"
    await kbd.getByRole('button', { name: 'h', exact: true }).tap();
    await kbd.getByRole('button', { name: 'i', exact: true }).tap();
    await kbd.getByRole('button', { name: 'SPACE / FIRE' }).tap();
    await expect
      .poll(async () => (await state(page)).wordCount, { timeout: 10_000 })
      .toBeGreaterThanOrEqual(1);

    // RU/EN toggle
    await kbd.getByRole('button', { name: 'RU', exact: true }).tap();
    await expect.poll(async () => (await state(page)).lang, { timeout: 5_000 }).toBe('ru');
    await kbd.getByRole('button', { name: 'EN', exact: true }).tap();
    await expect.poll(async () => (await state(page)).lang, { timeout: 5_000 }).toBe('en');

    // Emoji drawer + emoji fire
    const wordsBefore = (await state(page)).wordCount;
    await kbd.getByRole('button', { name: '⚡', exact: true }).tap();
    await expect(kbd.locator('.subq-emoji-drawer.open')).toBeVisible();
    await kbd.locator('.subq-emoji-drawer.open .subq-kbd-key').first().tap();
    await expect
      .poll(async () => (await state(page)).wordCount, { timeout: 10_000 })
      .toBeGreaterThan(wordsBefore);

    // Keyboard height calibration
    const h0 = await page.evaluate(
      () => getComputedStyle(document.documentElement).getPropertyValue('--kbd-height').trim()
    );
    await page.click('#btnKbdHeight');
    await expect(page.locator('#kbdHeightPopover')).toHaveClass(/open/);
    await page.click('#popPlus');
    await expect
      .poll(
        async () =>
          page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue('--kbd-height').trim()
          ),
        { timeout: 5_000 }
      )
      .not.toBe(h0);

    await context.close();
    expect(errors).toEqual([]);
  });

  test('7. Visual screenshots: hangar, boss fight, certificate, mobile kbd', async ({
    page,
    browser
  }) => {
    mkdirSync(SHOTS_DIR, { recursive: true });
    const errors = watchPage(page);
    const mocks = await mockSubqApi(page);

    // --- hangar-desktop.png (1280x800, verified key, mode cards) ---
    await gotoHangar(page);
    await setNickname(page, 'SHOTCALL');
    await verifyKeyInHangar(page);
    await expect(page.locator('#keyStatusMsg')).toContainText('SUBQ LIVE', { timeout: 10_000 });
    await page.waitForTimeout(400);
    await page.screenshot({ path: join(SHOTS_DIR, 'hangar-desktop.png') });

    // --- gameplay-boss-desktop.png ---
    await launchViaButton(page);
    await page.evaluate(() => window.__SUBQ_DEBUG__?.jumpToBoss('sol'));
    await waitForBossPhase(page, (b) => b.phase !== 'intro' && b.phase !== 'dead', 15_000);
    await expectLivePlayfield(page);
    await page.waitForTimeout(1200); // mid-fight: boss + ship + HUD visible
    await page.screenshot({ path: join(SHOTS_DIR, 'gameplay-boss-desktop.png') });

    // --- certificate-desktop.png ---
    await page.evaluate(() => window.__SUBQ_DEBUG__?.triggerVictory());
    await expect(page.locator('#callsignOverlay')).toHaveClass(/active/, { timeout: 10_000 });
    await expect(page.locator('#btnPrintCert')).toBeEnabled({ timeout: 30_000 });
    await page.click('#btnPrintCert');
    await expect(page.locator('#certOverlay')).toHaveClass(/active/, { timeout: 10_000 });
    await expect
      .poll(
        async () =>
          page.locator('#certPreviewImg').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
        { timeout: 10_000 }
      )
      .toBe(true);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(SHOTS_DIR, 'certificate-desktop.png') });

    // --- mobile-docked-kbd.png (390x844, enemies + docked keyboard) ---
    const mobCtx = await browser.newContext({
      baseURL: BASE,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true
    });
    const mobPage = await mobCtx.newPage();
    mobPage.on('pageerror', (err) => errors.push(`mobile pageerror: ${err}`));
    mobPage.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
        errors.push(`mobile console.error: ${msg.text()}`);
      }
    });
    await stubFonts(mobPage);
    await mobPage.goto('/');
    await setNickname(mobPage, 'PIXEL');
    await mobPage.click('#btnLaunchMission');
    await waitForMode(mobPage, 'playing');
    await expectLivePlayfield(mobPage);
    // Type a word so combat is visibly active
    const kbd = mobPage.locator('#dockedKbd');
    await kbd.getByRole('button', { name: 'b', exact: true }).tap();
    await kbd.getByRole('button', { name: 'o', exact: true }).tap();
    await kbd.getByRole('button', { name: 'o', exact: true }).tap();
    await kbd.getByRole('button', { name: 'm', exact: true }).tap();
    await kbd.getByRole('button', { name: 'SPACE / FIRE' }).tap();
    await mobPage.waitForTimeout(900);
    await mobPage.screenshot({ path: join(SHOTS_DIR, 'mobile-docked-kbd.png') });
    await mobCtx.close();

    void mocks;
    expect(errors).toEqual([]);
  });

  test('8. TRUE 4M Harness exchange: wave clear -> POST /v1/chat/completions -> banner + tokens', async ({
    page
  }) => {
    test.setTimeout(90_000);
    const errors = watchPage(page);
    const mocks = await mockSubqApi(page, {
      harnessHandler: () => ({
        json: {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  taunt: 'PILOT ANON FEARS MY WAVE',
                  formation: 'pincer',
                  special_words: ['VORTEX', 'ICE'],
                  speed_bonus: 1.2
                })
              }
            }
          ],
          usage: { prompt_tokens: 140, completion_tokens: 30, total_tokens: 170 }
        }
      })
    });

    await gotoHangar(page);
    await page.click('#modeCardTrue4m');
    await setNickname(page, 'HARNESS');
    await verifyKeyInHangar(page);
    await expect(page.locator('#keyStatusMsg')).toContainText('SUBQ LIVE', { timeout: 10_000 });
    await launchViaButton(page);

    const s0 = await state(page);
    expect(s0.gameMode).toBe('true4m');
    await expectLivePlayfield(page);

    // Type a real word so the wave transcript is non-empty.
    await typeWord(page, 'cats');
    await expect
      .poll(async () => (await state(page)).realTokens, { timeout: 10_000 })
      .toBeGreaterThan(0);

    const tokensBefore = (await state(page)).tokens;
    const h0 = await page.evaluate(() => window.__SUBQ_DEBUG__?.getHarnessStats());
    expect(h0?.harnessWavesCompleted ?? 0).toBe(0);

    // Clear the wave -> Harness exchange fires.
    await page.evaluate(() => window.__SUBQ_DEBUG__?.clearWave());

    // The accumulated wave transcript is POSTed to /v1/chat/completions.
    await expect
      .poll(() => mocks.harnessRequests.length, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const hReq = mocks.harnessRequests[0];
    const hMsgs = hReq.messages as { role?: string; content?: string }[];
    const payload = JSON.parse(hMsgs[1].content ?? '{}') as Record<string, unknown>;
    expect(payload.wave_number).toBe(1);
    expect(payload.next_wave_number).toBe(2);
    expect(payload.mode).toBe('true4m');
    expect(payload.wave_words_transcript).toContain('cats');

    // Directive applied: harness wave counted, banner shown, wave 2 spawns.
    await expect
      .poll(
        async () => (await page.evaluate(() => window.__SUBQ_DEBUG__?.getHarnessStats()))
          ?.harnessWavesCompleted,
        { timeout: 15_000 }
      )
      .toBe(1);
    const h1 = await page.evaluate(() => window.__SUBQ_DEBUG__?.getHarnessStats());
    expect(h1?.lastDirective?.formation).toBe('pincer');
    expect(h1?.lastDirective?.source).toBe('savant-live');

    await expect(page.locator('#harnessBanner')).toHaveClass(/visible/, { timeout: 5_000 });
    await expect(page.locator('#harnessSource')).toContainText('LIVE SAVANT');
    await expect(page.locator('#harnessFormation')).toContainText('PINCER');
    await expect(page.locator('#harnessTaunt')).toContainText('FEARS MY WAVE');

    // TRUE 4M: the wave context exchange pays real tokens toward 4M.
    await expect
      .poll(async () => (await state(page)).tokens, { timeout: 10_000 })
      .toBeGreaterThan(tokensBefore);
    const sEnd = await state(page);
    expect(sEnd.wave).toBe(2);
    expect(sEnd.invadersCount).toBeGreaterThan(0);

    // FX screenshot: wave 2 has VORTEX/ICE word enemies — fire VORTEX for
    // the swirl + multi-kill chips while the Harness banner is still up.
    await typeWord(page, 'vortex');
    await page.waitForTimeout(700);
    await page.screenshot({ path: join(SHOTS_DIR, 'gameplay-fx-desktop.png') });

    expect(errors).toEqual([]);
  });

  test('9. Special-word multi-kill duplicates the word K times into the wave buffer', async ({
    page
  }) => {
    const errors = watchPage(page);

    await gotoHangar(page);
    await setNickname(page, 'MULTIDUP');
    await launchViaButton(page);
    await expectLivePlayfield(page);

    // Force a directive wave whose priority word is FIRE (explosion FX).
    await page.evaluate(() =>
      window.__SUBQ_DEBUG__?.debugSpawnDirective(['FIRE'], 'phalanx')
    );
    await expect
      .poll(async () => (await state(page)).invadersCount, { timeout: 5_000 })
      .toBeGreaterThan(0);

    const dupBefore = (await page.evaluate(() =>
      window.__SUBQ_DEBUG__?.getHarnessStats()
    ))?.totalDuplicatedWords ?? 0;

    // FIRE the spec word: word enemy + AoE kills = K total kills -> K dupes.
    await typeWord(page, 'fire');
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.__SUBQ_DEBUG__?.getHarnessStats()))
            ?.totalDuplicatedWords ?? 0,
        { timeout: 15_000 }
      )
      .toBeGreaterThan(dupBefore);

    const hs = await page.evaluate(() => window.__SUBQ_DEBUG__?.getHarnessStats());
    const sNow = await state(page);
    expect(hs?.totalDuplicatedWords ?? 0).toBeGreaterThanOrEqual(dupBefore + 1);
    expect(sNow.totalDuplicatedWords ?? 0).toBe(hs?.totalDuplicatedWords ?? 0);
    expect(sNow.waveWordBufferLen ?? 0).toBeGreaterThan(0);
    await expect(page.locator('#arcadeToast')).toContainText('DUPES', { timeout: 5_000 });

    expect(errors).toEqual([]);
  });

  test('10. Desktop formation scales with tokens/waves (<=48) at lively speed', async ({
    page
  }) => {
    const errors = watchPage(page);

    await gotoHangar(page);
    await setNickname(page, 'SWARM');
    await launchViaButton(page);
    await expectLivePlayfield(page);

    const w1 = await state(page);
    const baseCount = w1.invadersTotal ?? 0;
    expect(baseCount).toBeGreaterThan(0);
    expect(baseCount).toBeLessThanOrEqual(48);

    // Push tokens near (but below) the 1M boss gate, then clear the wave:
    // the Harness-spawned next wave must be noticeably larger on desktop.
    await page.evaluate(() => window.__SUBQ_DEBUG__?.setTokens(900_000));
    await page.evaluate(() => window.__SUBQ_DEBUG__?.clearWave());

    await expect
      .poll(
        async () => {
          const s = await state(page);
          return s.wave === 2 && !s.boss ? s.invadersTotal : 0;
        },
        { timeout: 20_000 }
      )
      .toBeGreaterThan(baseCount);

    const s2 = await state(page);
    expect(s2.invadersTotal ?? 0).toBeLessThanOrEqual(48);
    expect(s2.boss).toBeNull(); // 900K stays below the 1M Opus gate

    // Lively desktop speed: the formation visibly drifts horizontally.
    const x0 = (await state(page)).canvas.invaderMinX;
    await page.waitForTimeout(600);
    const x1 = (await state(page)).canvas.invaderMinX;
    expect(x0).not.toBeNull();
    expect(x1).not.toBeNull();
    expect(Math.abs((x1 ?? 0) - (x0 ?? 0))).toBeGreaterThan(4);

    expect(errors).toEqual([]);
  });

  test('11. Auto key verify on launch + certificate support footer stays out of PNG', async ({
    page,
    context
  }) => {
    const errors = watchPage(page);
    // Mutable opts: the /v1/models route reads modelsStatus per-request, so
    // flipping it to 401 simulates a revoked key without re-routing.
    const apiOpts: MockSubqOptions = {};
    const mocks = await mockSubqApi(page, apiOpts);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE });

    // --- 1) Unverified valid key: LAUNCH auto-triggers GET /v1/models ---
    await gotoHangar(page);
    await setNickname(page, 'AUTOVER');
    await page.fill('#setupApiKey', 'subq_auto_key');
    // Chips flip to UNVERIFIED on edit; no manual VERIFY KEY click.
    await expect(page.locator('#chipSnapStatus')).toContainText('UNVERIFIED');
    await page.click('#btnLaunchMission');
    await waitForMode(page, 'playing');
    expect(mocks.modelsRequests.length, 'launch must auto-verify via /v1/models').toBe(1);
    expect(mocks.modelsRequests[0].authorization).toContain('subq_auto_key');
    expect((await state(page)).hasApiKey).toBe(true);
    expect((await state(page)).subqLive).toBe(true);

    // --- 2) Persisted key + API now 401: launch is BLOCKED with clear error ---
    await page.reload();
    await expect(page.locator('#prestartOverlay')).toBeVisible();
    apiOpts.modelsStatus = 401;
    await setNickname(page, 'AUTOVER');
    const modelsBefore = mocks.modelsRequests.length;
    await page.fill('#setupApiKey', 'subq_revoked_key');
    await page.click('#btnLaunchMission');
    await expect(page.locator('#keyStatusMsg')).toContainText('INVALID KEY', { timeout: 10_000 });
    await expect(page.locator('#keyStatusMsg')).toContainText('Offline Demo');
    await expect(page.locator('#setupApiKey')).toBeFocused();
    await expect(page.locator('#prestartOverlay')).toBeVisible();
    expect(mocks.modelsRequests.length, 'blocked launch still attempted one verify').toBe(
      modelsBefore + 1
    );

    // Launch button label restored after the failed verify.
    await expect(page.locator('#btnLaunchMission')).toHaveText('LAUNCH MISSION');

    // --- Clearing the key launches immediately in OFFLINE DEMO ---
    await page.click('#btnClearKey');
    const modelsBeforeOffline = mocks.modelsRequests.length;
    await page.click('#btnLaunchMission');
    await waitForMode(page, 'playing');
    expect(mocks.modelsRequests.length, 'offline demo must make ZERO /v1/models calls').toBe(
      modelsBeforeOffline
    );
    const sOffline = await state(page);
    expect(sOffline.hasApiKey).toBe(false);
    expect(sOffline.subqLive).toBe(false);

    // --- 3) Certificate overlay: support footer present, PNG stays clean ---
    await page.evaluate(() => window.__SUBQ_DEBUG__?.triggerVictory());
    await expect(page.locator('#callsignOverlay')).toHaveClass(/active/, { timeout: 10_000 });
    await expect(page.locator('#btnPrintCert')).toBeEnabled({ timeout: 30_000 });
    await page.click('#btnPrintCert');
    await expect(page.locator('#certOverlay')).toHaveClass(/active/, { timeout: 10_000 });

    await expect(page.locator('#linkPatreon')).toHaveAttribute(
      'href',
      'https://www.patreon.com/cw/QRpeach'
    );
    await expect(page.locator('#linkPatreon')).toHaveAttribute('target', '_blank');
    await expect(page.locator('#linkPatreon')).toHaveAttribute('rel', /noopener/);
    await expect(page.locator('#linkGithubIssues')).toHaveAttribute(
      'href',
      'https://github.com/QRpeachKZ/subq-invaders/issues/new'
    );
    await expect(page.locator('#usdtAddress')).toHaveText('TMcJBSkYdr4EvULdnBoKuMKFcoCY2pk6Cw');

    const qr = page.locator('#certSupportBar img');
    await expect(qr).toBeVisible();
    await expect
      .poll(async () => qr.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
        timeout: 10_000
      })
      .toBe(true);

    await page.click('#btnCopyUsdt');
    await expect(page.locator('#arcadeToast')).toContainText('USDT TRC20 ADDRESS COPIED', {
      timeout: 5_000
    });

    // The certificate PNG itself is still exactly 1200x675 — parse the IHDR
    // straight out of the data URL that DOWNLOAD PNG would save.
    const img = page.locator('#certPreviewImg');
    await expect
      .poll(async () => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0), {
        timeout: 10_000
      })
      .toBe(true);
    const dataUrl = await img.evaluate((el: HTMLImageElement) => el.src);
    expect(dataUrl.startsWith('data:image/png')).toBeTruthy();
    const png = Buffer.from(dataUrl.split(',')[1], 'base64');
    expect(png.readUInt32BE(16), 'PNG IHDR width').toBe(1200);
    expect(png.readUInt32BE(20), 'PNG IHDR height').toBe(675);

    expect(errors).toEqual([]);
  });
});
