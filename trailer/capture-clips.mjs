#!/usr/bin/env node
// SUBQ // INVADERS — X Promo Trailer, Step 1: raw clip capture.
// Serves dist/ locally, drives the real game in Playwright Chromium with
// recordVideo, then converts/trims the .webm captures into crisp H.264 MP4s
// (30fps) plus the 1200x675 Savant certificate PNG in trailer/raw/.
//
// Usage: node trailer/capture-clips.mjs

import { chromium } from 'playwright';
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const RAW_DIR = join(ROOT, 'trailer', 'raw');
const HERMES_FFMPEG = '/home/grokbot/.hermes/tools/ffmpeg-9.0.1-linux-x64/bin';

// ---------------------------------------------------------------------------
// Tool resolution
// ---------------------------------------------------------------------------

function resolveTool(name) {
  const candidates = [name, join(HERMES_FFMPEG, name)];
  for (const c of candidates) {
    if (c.includes('/')) {
      if (existsSync(c)) return c;
    } else {
      const r = spawnSync('which', [c], { encoding: 'utf8' });
      if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
    }
  }
  throw new Error(`Cannot find ${name} (checked PATH and ${HERMES_FFMPEG})`);
}

const FFMPEG = resolveTool('ffmpeg');
const FFPROBE = resolveTool('ffprobe');

function chromiumExecutable() {
  const base = join(homedir(), '.cache', 'ms-playwright');
  const dirs = readdirSyncSafe(base)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const d of dirs) {
    const p = join(base, d, 'chrome-linux64', 'chrome');
    if (existsSync(p)) return p;
  }
  throw new Error('No Playwright Chromium binary found under ~/.cache/ms-playwright');
}

import { readdirSync } from 'node:fs';
function readdirSyncSafe(p) {
  try {
    return readdirSync(p);
  } catch {
    return [];
  }
}

// Chrome needs bundled libs not present on this host.
const CHROME_LIBS = [
  '/home/grokbot/.local/chrome-libs/usr/lib/x86_64-linux-gnu',
  '/home/grokbot/.local/chrome-libs/lib/x86_64-linux-gnu'
];
process.env.LD_LIBRARY_PATH = [...CHROME_LIBS, process.env.LD_LIBRARY_PATH ?? '']
  .filter(Boolean)
  .join(':');

// ---------------------------------------------------------------------------
// Static server for dist/
// ---------------------------------------------------------------------------

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg'
};

async function startStaticServer() {
  const server = createServer(async (req, res) => {
    try {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p === '/') p = '/index.html';
      const file = join(DIST, p);
      if (!file.startsWith(DIST)) {
        res.writeHead(403).end();
        return;
      }
      const data = await readFile(file);
      res.writeHead(200, {
        'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      res.end(data);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, url: `http://127.0.0.1:${port}` };
}

// ---------------------------------------------------------------------------
// ffmpeg helpers
// ---------------------------------------------------------------------------

function ffmpeg(args) {
  const r = spawnSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', ...args], {
    encoding: 'utf8'
  });
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed (${r.status}):\n${r.stderr}\nargs: ${args.join(' ')}`);
  }
}

function ffprobeJson(file) {
  const r = spawnSync(
    FFPROBE,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file],
    { encoding: 'utf8' }
  );
  if (r.status !== 0) throw new Error(`ffprobe failed for ${file}:\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

const ENC = ['-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-an'];

/** Single-window trim/convert of a Playwright .webm into an MP4. */
function convertClip(webm, outFile, { ss = 0, dur, width, height }) {
  ffmpeg([
    '-ss', String(ss),
    '-i', webm,
    '-t', String(dur),
    '-vf', `fps=30,scale=${width}:${height}:flags=lanczos`,
    ...ENC,
    '-movflags', '+faststart',
    outFile
  ]);
}

/** Multi-segment concat (same source) -> one MP4. segments: [{ss,dur}] */
function stitchClip(webm, outFile, segments, { width, height }) {
  const args = [];
  const labels = [];
  segments.forEach((seg, i) => {
    // -ss/-t BEFORE -i so they apply as per-input options (read window).
    args.push('-ss', String(seg.ss), '-t', String(seg.dur), '-i', webm);
    labels.push(`[${i}:v]fps=30,scale=${width}:${height}:flags=lanczos,setsar=1[v${i}]`);
  });
  const concat = segments.map((_, i) => `[v${i}]`).join('') + `concat=n=${segments.length}:v=1:a=0[out]`;
  args.push(
    '-filter_complex', [...labels, concat].join(';'),
    '-map', '[out]',
    ...ENC,
    '-movflags', '+faststart',
    outFile
  );
  ffmpeg(args);
}

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function watchPage(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) {
      errors.push(`console.error: ${m.text()}`);
    }
  });
  return errors;
}

async function stubFonts(page) {
  await page.route('**://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('**://fonts.gstatic.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'font/woff2', body: '' })
  );
}

/** Mock every api.subq.ai endpoint so nothing leaves the machine. */
async function mockSubqApi(page, { savantJson } = {}) {
  await page.route('**/v1/models', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        object: 'list',
        data: [{ id: 'subq-snap-1.3' }, { id: 'subq-savant-1.4' }]
      })
    })
  );
  await page.route('**/v1/systemone', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        model: 'subq-snap-latest',
        answers: {
          coherent: { type: 'noul', noul: 0.95 },
          quality: { type: 'score', score: 2.6 }
        },
        usage: { input_tokens: 24, output_tokens: 0 }
      })
    })
  );
  await page.route('**/v1/chat/completions', (route) => {
    let body = {};
    try {
      body = route.request().postDataJSON();
    } catch { /* ignore */ }
    const msgs = body.messages;
    const userContent = typeof msgs?.[1]?.content === 'string' ? msgs[1].content : '';
    let isHarness = false;
    try {
      isHarness = typeof JSON.parse(userContent)?.wave_number === 'number';
    } catch { /* not json */ }
    const payload = isHarness
      ? {
          taunt: 'SIM HARNESS: HOLD STILL.',
          formation: 'phalanx',
          special_words: ['VORTEX'],
          speed_bonus: 1.05
        }
      : (savantJson ?? {
          callsign: 'ACE_PILOT',
          verdict: 'Clean signal — real pilot words all the way.',
          highlighted_words: ['hello']
        });
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        choices: [{ message: { content: JSON.stringify(payload) } }],
        usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 }
      })
    });
  });
}

async function state(page) {
  return page.evaluate(() => window.__SUBQ_DEBUG__?.getState() ?? null);
}

async function waitFor(page, pred, timeout = 20000, what = 'condition') {
  const deadline = Date.now() + timeout;
  let last = null;
  while (Date.now() < deadline) {
    last = await state(page);
    if (last && pred(last)) return last;
    await sleep(90);
  }
  throw new Error(`Timed out waiting for ${what}; last state: ${JSON.stringify(last?.runMode)}`);
}

async function launchGame(page, baseUrl, { nick, apiKey } = {}) {
  await page.goto(`${baseUrl}/`);
  await page.waitForSelector('#prestartOverlay', { state: 'visible', timeout: 15000 });
  if (nick) await page.fill('#setupNickname', nick);
  if (apiKey) {
    await page.fill('#setupApiKey', apiKey);
    await page.click('#btnVerifyKey');
    await page.waitForFunction(
      () => document.getElementById('keyStatusMsg')?.textContent?.includes('SUBQ LIVE'),
      null,
      { timeout: 15000 }
    );
  }
  await page.click('#btnLaunchMission');
  await waitFor(page, (s) => s.runMode === 'playing', 20000, 'runMode=playing');
}

/** Type + submit a word through the real #wordInput (native keyboard path). */
async function typeWord(page, word, { submit = 'space', delay = 45 } = {}) {
  const input = page.locator('#wordInput');
  await input.pressSequentially(word, { delay });
  if (submit === 'space') await input.press(' ');
  else if (submit === 'enter') await input.press('Enter');
  else await input.press('.');
  await sleep(110);
}

// Defense action -> accepted English word (constants.ts DEFENSE_GROUPS).
const DEFENSE_WORD = {
  dodge: 'DODGE',
  defend: 'DEFEND',
  counter: 'COUNTER',
  reflect: 'REFLECT'
};

// Secret FX crit words (SECRET_BOSS_FX_WORDS), kept <=6 letters.
const CRIT_WORDS = ['FIRE', 'ICE', 'STORM', 'SHOCK', 'BLAST', 'PURGE', 'NULL', 'BAN'];
const FILLER_WORDS = ['nova', 'comet', 'pulse', 'orbit', 'drift', 'blaze', 'flux', 'ember'];

// ---------------------------------------------------------------------------
// Clip: waves + special-word FX + Harness banner
// ---------------------------------------------------------------------------

async function clipWavesFx(browser, baseUrl, tmpRoot) {
  const dir = await mkdtemp(join(tmpRoot, 'waves-'));
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir, size: { width: 1280, height: 720 } }
  });
  const page = await context.newPage();
  watchPage(page);
  await stubFonts(page);
  await mockSubqApi(page);
  const t0 = Date.now();
  const mark = () => (Date.now() - t0) / 1000;

  await launchGame(page, baseUrl, { nick: 'SUBQ_ACE' });
  await page.evaluate(() =>
    window.__SUBQ_DEBUG__.debugSpawnDirective(
      ['LIGHTNING', 'VORTEX', 'FIRE', 'ICE', 'SHOCK', 'GRAVITY'],
      'swarm'
    )
  );
  const hot = mark();
  await sleep(350);

  // Special [WORD] enemies -> elemental FX chains + multi-kill chips.
  for (const w of ['LIGHTNING', 'VORTEX', 'FIRE', 'ICE']) {
    await typeWord(page, w);
  }
  // Keep the bolts curving while the wave thins out.
  for (const w of ['nova', 'comet', 'pulse', 'orbit', 'blaze']) {
    await typeWord(page, w);
    if (w === 'orbit') {
      await page.evaluate(() => window.__SUBQ_DEBUG__.clearWave());
    }
  }
  // SUBQ HARNESS opponent banner after the wave clear.
  await page.waitForFunction(
    () => document.getElementById('harnessBanner')?.classList.contains('visible'),
    null,
    { timeout: 12000 }
  );
  await sleep(1400);
  await context.close();

  const webm = (await readdir(dir)).find((f) => f.endsWith('.webm'));
  return { webm: join(dir, webm), ss: hot - 0.6, dur: 6.2, width: 1280, height: 720 };
}

// ---------------------------------------------------------------------------
// Clip: boss fight (sol / opus / subq)
// ---------------------------------------------------------------------------

async function clipBoss(browser, baseUrl, tmpRoot, bossId) {
  const dir = await mkdtemp(join(tmpRoot, `boss-${bossId}-`));
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir, size: { width: 1280, height: 720 } }
  });
  const page = await context.newPage();
  watchPage(page);
  await stubFonts(page);
  await mockSubqApi(page);
  const t0 = Date.now();
  const mark = () => (Date.now() - t0) / 1000;

  await launchGame(page, baseUrl, { nick: `PILOT_${bossId.toUpperCase()}` });
  await page.evaluate((id) => window.__SUBQ_DEBUG__.jumpToBoss(id), bossId);

  const events = []; // {action, t0, t1, attacksLeft}
  let cur = null;
  let stintStart = null; // start of the CURRENT exhausted window
  let lastExhaust = null; // most recent exhausted window start
  let chosenExhaust = null;
  let critIdx = 0;
  let fillerIdx = 0;
  const deadline = Date.now() + 55_000;

  const satisfactory = (evs) => {
    if (bossId === 'opus') return evs.some((e) => e.action === 'defend');
    if (bossId === 'subq') return evs.some((e) => e.action === 'counter' || e.action === 'reflect');
    return evs.length > 0; // sol only has dodge
  };
  const pickPreferred = (evs) => {
    if (bossId === 'subq') {
      return evs.find((e) => e.action === 'counter') ?? evs.find((e) => e.action === 'reflect') ?? evs.at(-1);
    }
    if (bossId === 'opus') return evs.find((e) => e.action === 'defend') ?? evs.at(-1);
    return evs.at(-1);
  };

  while (Date.now() < deadline) {
    const s = await state(page);
    if (!s?.boss) break;
    const b = s.boss;
    const now = mark();

    if (b.phase === 'attacking' && b.requiredAction) {
      if (!cur || cur.action !== b.requiredAction || (b.attacksLeft ?? 9) < cur.attacksLeft) {
        if (cur && cur.t1 == null) cur.t1 = now;
        if (cur) events.push(cur);
        cur = { action: b.requiredAction, attacksLeft: b.attacksLeft ?? 0, t0: now, t1: null };
        await typeWord(page, DEFENSE_WORD[b.requiredAction] ?? 'DODGE');
      }
    } else if (cur) {
      cur.t1 = now;
      events.push(cur);
      cur = null;
    }

    if (b.phase === 'exhausted') {
      if (stintStart == null) {
        stintStart = now;
        lastExhaust = now;
      }
      // Rapid-fire words + secret-FX crits while the boss is spent.
      // Stop feeding below 45 HP so the boss can't die mid-clip.
      if (b.hp > 45) {
        const word = b.hp > 90 ? CRIT_WORDS[critIdx++ % CRIT_WORDS.length] : FILLER_WORDS[fillerIdx++ % FILLER_WORDS.length];
        await typeWord(page, word, { submit: critIdx % 3 === 0 ? 'dot' : 'space' });
      }
      const evs = events.filter((e) => e.t1 != null && e.t1 <= stintStart + 0.05);
      if (satisfactory(evs) && now - stintStart > 3.4) {
        chosenExhaust = stintStart;
        break;
      }
    } else {
      stintStart = null;
    }
    await sleep(100);
  }
  if (cur) {
    cur.t1 = mark();
    events.push(cur);
  }
  await context.close();

  const webm = (await readdir(dir)).find((f) => f.endsWith('.webm'));
  const exhaustMark = chosenExhaust ?? lastExhaust;
  const evs = events.filter((e) => e.t1 != null && (!exhaustMark || e.t1 <= exhaustMark + 0.05));
  const preferred = pickPreferred(evs);
  if (!preferred || exhaustMark == null) {
    throw new Error(`boss ${bossId}: not enough fight captured (events=${events.length})`);
  }
  // seg1: charge beam -> typed defense -> dash/block/counter resolve.
  // seg2: EXHAUSTED -> rapid-fire crit bolts.
  const segments = [
    { ss: Math.max(0, preferred.t1 - 1.75), dur: 2.05 },
    { ss: Math.max(0, exhaustMark - 0.5), dur: 3.0 }
  ];
  return { webm: join(dir, webm), segments, width: 1280, height: 720, bossId };
}

// ---------------------------------------------------------------------------
// Clip: warp outro (128K -> 4M)
// ---------------------------------------------------------------------------

async function clipWarpOutro(browser, baseUrl, tmpRoot) {
  const dir = await mkdtemp(join(tmpRoot, 'warp-'));
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir, size: { width: 1280, height: 720 } }
  });
  const page = await context.newPage();
  watchPage(page);
  await stubFonts(page);
  await mockSubqApi(page);
  const t0 = Date.now();
  const mark = () => (Date.now() - t0) / 1000;

  await launchGame(page, baseUrl, { nick: 'WARP_PILOT' });
  await page.evaluate(() => window.__SUBQ_DEBUG__.triggerOutro());
  const hot = mark();
  await sleep(4600); // outro duration is 4.45s; trim before victory overlay
  await context.close();

  const webm = (await readdir(dir)).find((f) => f.endsWith('.webm'));
  return { webm: join(dir, webm), ss: hot - 0.4, dur: 4.2, width: 1280, height: 720 };
}

// ---------------------------------------------------------------------------
// Clip: mobile portrait + docked keyboard
// ---------------------------------------------------------------------------

async function clipMobile(browser, baseUrl, tmpRoot) {
  const dir = await mkdtemp(join(tmpRoot, 'mobile-'));
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    recordVideo: { dir, size: { width: 390, height: 844 } }
  });
  const page = await context.newPage();
  watchPage(page);
  await stubFonts(page);
  await mockSubqApi(page);
  const t0 = Date.now();
  const mark = () => (Date.now() - t0) / 1000;

  await launchGame(page, baseUrl, { nick: 'THUMB' });
  await waitFor(page, (s) => (s.canvas?.renderedInvaders ?? 0) > 0, 15000, 'invaders rendered');
  const hot = mark();
  await sleep(300);

  const kbd = page.locator('#dockedKbd');
  // Scope to .subq-kbd-row so the '⚡' EMOJI toggle never collides with the
  // identical '⚡' button inside the emoji drawer (Playwright strict mode).
  const tapKey = async (name) => {
    await kbd.locator('.subq-kbd-row').getByRole('button', { name, exact: true }).tap();
    await sleep(85);
  };
  const typeMobileWord = async (word) => {
    for (const ch of word) await tapKey(ch);
    await tapKey('SPACE / FIRE');
    await sleep(140);
  };

  const words = ['nova', 'comet', 'pulse', 'orbit', 'blaze', 'drift'];
  let wi = 0;
  let emojiCount = 0;
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    await typeMobileWord(words[wi++ % words.length]);
    // Twice per clip: open the emoji drawer and fire a hidden-arsenal bolt.
    if (emojiCount < 2 && wi % 3 === 0) {
      await tapKey('⚡'); // EMOJI drawer toggle
      await sleep(250);
      const em = emojiCount === 0 ? '⚡' : '💥';
      await page.locator('.subq-emoji-drawer').getByRole('button', { name: em, exact: true }).tap();
      await sleep(300);
      emojiCount++;
    }
  }
  await context.close();

  const webm = (await readdir(dir)).find((f) => f.endsWith('.webm'));
  return { webm: join(dir, webm), ss: hot - 0.5, dur: 5.5, width: 390, height: 844 };
}

// ---------------------------------------------------------------------------
// Certificate PNG (no video)
// ---------------------------------------------------------------------------

async function captureCertificate(browser, baseUrl) {
  const savantJson = {
    callsign: 'SINGULARITY-ACE',
    verdict:
      'Cut through 4,000,000 tokens of chaos with surgical precision. Sol, Opus, and SubQ fell in silence.',
    highlighted_words: ['LIGHTNING', 'VORTEX', 'SINGULARITY']
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();
  watchPage(page);
  await stubFonts(page);
  await mockSubqApi(page, { savantJson });

  await launchGame(page, baseUrl, { nick: 'SINGULARITY', apiKey: 'subq_trailer_key' });
  await page.evaluate(() => window.__SUBQ_DEBUG__.triggerVictory());

  await page.waitForSelector('#callsignOverlay.active', { timeout: 15000 });
  await page.waitForFunction(
    () => !document.getElementById('btnPrintCert')?.disabled,
    null,
    { timeout: 30000 }
  );
  await page.click('#btnPrintCert');
  await page.waitForSelector('#certOverlay.active', { timeout: 10000 });
  await page.waitForFunction(
    () => {
      const img = document.getElementById('certPreviewImg');
      return img && img.complete && img.naturalWidth === 1200 && img.naturalHeight === 675;
    },
    null,
    { timeout: 15000 }
  );
  const src = await page.evaluate(() => document.getElementById('certPreviewImg').src);
  await context.close();

  const b64 = src.replace(/^data:image\/png;base64,/, '');
  await writeFile(join(RAW_DIR, 'cert_1200x675.png'), Buffer.from(b64, 'base64'));
  return 'cert_1200x675.png';
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  await mkdir(RAW_DIR, { recursive: true });
  const { server, url } = await startStaticServer();
  const tmpRoot = await mkdtemp(join(tmpdir(), 'subq-trailer-'));
  const report = [];

  const browser = await chromium.launch({
    executablePath: chromiumExecutable(),
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-dev-shm-usage']
  });

  try {
    // --- video clips -------------------------------------------------------
    const jobs = [
      { name: 'clip_waves_fx.mp4', fn: clipWavesFx },
      { name: 'clip_boss_sol.mp4', fn: (b, u, t) => clipBoss(b, u, t, 'sol') },
      { name: 'clip_boss_opus.mp4', fn: (b, u, t) => clipBoss(b, u, t, 'opus') },
      { name: 'clip_boss_subq.mp4', fn: (b, u, t) => clipBoss(b, u, t, 'subq') },
      { name: 'clip_warp_outro.mp4', fn: clipWarpOutro },
      { name: 'clip_mobile.mp4', fn: clipMobile }
    ];

    const only = process.argv[2] ? new Set(process.argv[2].split(',')) : null;
    for (const job of jobs) {
      if (only && !only.has(job.name) && !only.has(job.name.replace('.mp4', ''))) continue;
      const out = join(RAW_DIR, job.name);
      process.stdout.write(`[capture] ${job.name} ... `);
      const cap = await job.fn(browser, url, tmpRoot);
      if (cap.segments) {
        stitchClip(cap.webm, out, cap.segments, { width: cap.width, height: cap.height });
      } else {
        convertClip(cap.webm, out, cap);
      }
      await rm(dirname(cap.webm), { recursive: true, force: true });
      report.push(out);
      console.log('done');
    }

    // --- certificate -------------------------------------------------------
    if (!only || only.has('cert_1200x675.png') || only.has('cert')) {
      process.stdout.write('[capture] cert_1200x675.png ... ');
      await captureCertificate(browser, url);
      console.log('done');
      report.push(join(RAW_DIR, 'cert_1200x675.png'));
    }
  } finally {
    await browser.close();
    server.close();
    await rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }

  // --- verify ---------------------------------------------------------------
  console.log('\n[verify] ffprobe report:');
  let failures = 0;
  for (const file of report) {
    const meta = ffprobeJson(file);
    const v = meta.streams?.find((s) => s.codec_type === 'video');
    const dur = parseFloat(meta.format?.duration ?? '0');
    if (file.endsWith('.png')) {
      const ok = v?.width === 1200 && v?.height === 675;
      console.log(
        `${ok ? 'OK ' : 'BAD'} ${file}  ${v?.width}x${v?.height}  ${v?.codec_name ?? 'png'}  ${dur}s`
      );
      if (!ok) failures++;
    } else {
      const ok =
        dur >= 3.5 &&
        (v?.nb_frames ?? 0) > 0 &&
        v?.codec_name === 'h264' &&
        v?.width != null;
      console.log(
        `${ok ? 'OK ' : 'BAD'} ${file}  ${v?.width}x${v?.height}  ${v?.codec_name}  ` +
          `${dur.toFixed(2)}s  ${v?.nb_frames ?? '?'} frames  ${v?.pix_fmt}`
      );
      if (!ok) failures++;
    }
  }
  if (failures) {
    console.error(`\n${failures} output(s) failed verification`);
    process.exit(1);
  }
  console.log('\nAll clips verified.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
