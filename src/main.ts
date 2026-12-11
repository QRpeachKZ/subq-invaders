// SUBQ // INVADERS — app entrypoint.
// Wires every DOM element from index.html: pre-start hangar, HUD toggles,
// settings modal, game over / callsign / certificate flows, debug hooks.

import './styles/main.css';
import { GameEngine, createGameEngine } from './game/engine';
import type { EngineConfig } from './game/engine';
import {
  NICKNAME_MAX_LEN,
  NICKNAME_MIN_LEN,
  NICKNAME_PATTERN
} from './game/constants';
import {
  addLeaderboardEntry,
  clearApiKey,
  clearCheckpoint,
  getApiKey,
  getGameMode,
  getKbdHeight,
  getNickname,
  listLeaderboard,
  loadCheckpoint,
  loadSnapEnabled,
  setApiKey,
  setGameMode,
  setKbdHeight,
  setNickname
} from './game/storage';
import {
  analyzeBlackBoxWithSavant,
  buildFallbackVerdict,
  verifySubQKey
} from './subq/client';
import type { KeyVerificationResult } from './game/types';
import { generateCertificatePNG } from './render/voxels';
import type { CertificateParams } from './render/voxels';
import { audioEngine } from './audio/engine';
import { createDockedKeyboard } from './ui/keyboard';
import type { DockedKeyboardController } from './ui/keyboard';
import type {
  GameMode,
  HarnessDirective,
  Lang,
  League,
  SavantVerdict,
  Theme
} from './game/types';
import { formatTime } from './render/voxels';

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el;
}
function $in<T extends HTMLElement>(id: string): T {
  return $(id) as T;
}

const els = {
  appShell: $in<HTMLElement>('appShell'),
  playfieldWrap: $in<HTMLElement>('playfieldWrap'),
  gameCanvas: $in<HTMLCanvasElement>('gameCanvas'),
  wordInput: $in<HTMLInputElement>('wordInput'),
  fireBtn: $in<HTMLElement>('fireBtn'),
  dockedKbd: $in<HTMLElement>('dockedKbd'),
  breachVignette: $in<HTMLElement>('breachVignette'),
  arcadeToast: $in<HTMLElement>('arcadeToast'),
  harnessBanner: $in<HTMLElement>('harnessBanner'),
  harnessSource: $in<HTMLElement>('harnessSource'),
  harnessFormation: $in<HTMLElement>('harnessFormation'),
  harnessTaunt: $in<HTMLElement>('harnessTaunt'),

  modeBadge: $in<HTMLElement>('modeBadge'),
  pilotChip: $in<HTMLElement>('pilotChip'),
  snapStatusPill: $in<HTMLElement>('snapStatusPill'),
  debugActions: $in<HTMLElement>('debugActions'),

  prestartOverlay: $in<HTMLElement>('prestartOverlay'),
  setupNickname: $in<HTMLInputElement>('setupNickname'),
  nickError: $in<HTMLElement>('nickError'),
  setupApiKey: $in<HTMLInputElement>('setupApiKey'),
  btnToggleKeyVis: $in<HTMLElement>('btnToggleKeyVis'),
  btnVerifyKey: $in<HTMLElement>('btnVerifyKey'),
  btnClearKey: $in<HTMLElement>('btnClearKey'),
  keyStatusMsg: $in<HTMLElement>('keyStatusMsg'),
  chipSnapStatus: $in<HTMLElement>('chipSnapStatus'),
  chipSavantStatus: $in<HTMLElement>('chipSavantStatus'),
  modeCardLite: $in<HTMLElement>('modeCardLite'),
  modeCardTrue4m: $in<HTMLElement>('modeCardTrue4m'),
  setupSnapToggle: $in<HTMLInputElement>('setupSnapToggle'),
  checkpointBanner: $in<HTMLElement>('checkpointBanner'),
  checkpointInfo: $in<HTMLElement>('checkpointInfo'),
  btnResumeCheckpoint: $in<HTMLElement>('btnResumeCheckpoint'),
  btnResetCheckpoint: $in<HTMLElement>('btnResetCheckpoint'),
  twRu: $in<HTMLElement>('twRu'),
  twEn: $in<HTMLElement>('twEn'),
  btnLaunchMission: $in<HTMLButtonElement>('btnLaunchMission'),
  preKbdToggle: $in<HTMLElement>('preKbdToggle'),
  preHeightVal: $in<HTMLElement>('preHeightVal'),
  preMinus: $in<HTMLElement>('preMinus'),
  prePlus: $in<HTMLElement>('prePlus'),
  preSlider: $in<HTMLInputElement>('preSlider'),

  btnPilotSettings: $in<HTMLElement>('btnPilotSettings'),
  btnKbdHeight: $in<HTMLElement>('btnKbdHeight'),
  kbdHeightPopover: $in<HTMLElement>('kbdHeightPopover'),
  popHeightVal: $in<HTMLElement>('popHeightVal'),
  popMinus: $in<HTMLElement>('popMinus'),
  popSlider: $in<HTMLInputElement>('popSlider'),
  popPlus: $in<HTMLElement>('popPlus'),
  btnKbdMode: $in<HTMLElement>('btnKbdMode'),
  btnOst: $in<HTMLElement>('btnOst'),
  ostTrackLabel: $in<HTMLElement>('ostTrackLabel'),
  btnTheme: $in<HTMLElement>('btnTheme'),

  settingsOverlay: $in<HTMLElement>('settingsOverlay'),
  settingsNickname: $in<HTMLInputElement>('settingsNickname'),
  settingsKeyMsg: $in<HTMLElement>('settingsKeyMsg'),
  settingsApiKey: $in<HTMLInputElement>('settingsApiKey'),
  btnSettingsToggleVis: $in<HTMLElement>('btnSettingsToggleVis'),
  btnSettingsVerify: $in<HTMLElement>('btnSettingsVerify'),
  btnSettingsClear: $in<HTMLElement>('btnSettingsClear'),
  settingsSnapChip: $in<HTMLElement>('settingsSnapChip'),
  settingsSavantChip: $in<HTMLElement>('settingsSavantChip'),
  settingsSnapToggle: $in<HTMLInputElement>('settingsSnapToggle'),
  btnSettingsClose: $in<HTMLElement>('btnSettingsClose'),

  gameOverOverlay: $in<HTMLElement>('gameOverOverlay'),
  goTokens: $in<HTMLElement>('goTokens'),
  goRealTokens: $in<HTMLElement>('goRealTokens'),
  goTime: $in<HTMLElement>('goTime'),
  goRank: $in<HTMLElement>('goRank'),
  btnResumeFromGameOver: $in<HTMLElement>('btnResumeFromGameOver'),
  btnRetry: $in<HTMLElement>('btnRetry'),
  btnCrashPng: $in<HTMLElement>('btnCrashPng'),

  callsignOverlay: $in<HTMLElement>('callsignOverlay'),
  callsignSlots: Array.from(document.querySelectorAll<HTMLInputElement>('.cs-slot')),
  savantDecodeLabel: $in<HTMLElement>('savantDecodeLabel'),
  savantStatusBadge: $in<HTMLElement>('savantStatusBadge'),
  decodePct: $in<HTMLElement>('decodePct'),
  decodeBar: $in<HTMLElement>('decodeBar'),
  tabPc: $in<HTMLElement>('tabPc'),
  tabMob: $in<HTMLElement>('tabMob'),
  lbList: $in<HTMLElement>('lbList'),
  btnPrintCert: $in<HTMLButtonElement>('btnPrintCert'),

  certOverlay: $in<HTMLElement>('certOverlay'),
  certPreviewImg: $in<HTMLImageElement>('certPreviewImg'),
  certMetaSummary: $in<HTMLElement>('certMetaSummary'),
  btnDownloadPng: $in<HTMLElement>('btnDownloadPng'),
  btnCopyX: $in<HTMLElement>('btnCopyX'),
  btnPlayAgain: $in<HTMLElement>('btnPlayAgain'),
  usdtAddress: $in<HTMLElement>('usdtAddress'),
  btnCopyUsdt: $in<HTMLElement>('btnCopyUsdt')
};

// ---------------------------------------------------------------------------
// App state
// ---------------------------------------------------------------------------

let selectedMode: GameMode = getGameMode();
let selectedLang: Lang = 'en';
let currentTheme: Theme = 'obsidian';
let lbLeague: League = 'MOBILE';
let decodeReady = false;
let lastCertDataUrl = '';
let lastXPostText = '';
let lastVerifyResult: KeyVerificationResult | null = null;
let lastVerifiedKey = '';
let launchingInProgress = false;
let engine: GameEngine | null = null;
let kbd: DockedKeyboardController | null = null;

const isTouchDevice =
  window.matchMedia('(pointer: coarse)').matches ||
  'ontouchstart' in window ||
  window.innerWidth <= 760;

// ---------------------------------------------------------------------------
// Small UI helpers
// ---------------------------------------------------------------------------

function showOverlay(el: HTMLElement): void {
  el.classList.add('active');
}
function hideOverlay(el: HTMLElement): void {
  el.classList.remove('active');
}

function isAnyOverlayOpen(): boolean {
  return (
    els.settingsOverlay.classList.contains('active') ||
    els.gameOverOverlay.classList.contains('active') ||
    els.callsignOverlay.classList.contains('active') ||
    els.certOverlay.classList.contains('active')
  );
}

function toast(msg: string): void {
  // Reuse engine toast if available, else write directly.
  if (engine) engine.showToast(msg);
  else {
    els.arcadeToast.textContent = msg;
    els.arcadeToast.className = 'arcade-toast show info';
    setTimeout(() => els.arcadeToast.classList.remove('show'), 1600);
  }
}

function formatTokensLocal(n: number): string {
  return Math.floor(n).toLocaleString('en-US');
}

function validateNickname(raw: string): { ok: boolean; nick: string; error: string } {
  const nick = raw.trim().toUpperCase();
  if (nick.length < NICKNAME_MIN_LEN) {
    return { ok: false, nick, error: `NICKNAME NEEDS ${NICKNAME_MIN_LEN}-${NICKNAME_MAX_LEN} CHARS` };
  }
  if (nick.length > NICKNAME_MAX_LEN || !NICKNAME_PATTERN.test(nick)) {
    return { ok: false, nick, error: `USE A-Z 0-9 _ - ONLY (MAX ${NICKNAME_MAX_LEN})` };
  }
  return { ok: true, nick, error: '' };
}

// ---------------------------------------------------------------------------
// Status chips
// ---------------------------------------------------------------------------

function chipClassForStatus(status: string): string {
  switch (status) {
    case 'ready':
    case 'live':
      return 'live ready';
    case 'snap-only':
    case 'savant-only':
      return 'ready';
    case 'early-access':
      return 'early';
    case 'invalid-key':
    case 'forbidden':
      return 'invalid error';
    case 'unverified':
      return 'warn';
    case 'offline':
    case 'error':
      return 'warn';
    default:
      return 'demo';
  }
}

function setChip(el: HTMLElement, label: string, status: string): void {
  el.textContent = label;
  el.className = `status-chip ${chipClassForStatus(status)}`;
}

function applyVerifyResultToChips(
  res: KeyVerificationResult,
  snapChip: HTMLElement,
  savantChip: HTMLElement
): void {
  const hasKey = !!getApiKey().trim();
  if (!hasKey) {
    setChip(snapChip, 'SNAP: DEMO', 'demo');
    setChip(savantChip, 'SAVANT: DEMO', 'demo');
    return;
  }
  if (res.ok) {
    setChip(snapChip, res.snapAvailable ? 'SNAP: LIVE' : 'SNAP: N/A', res.snapAvailable ? 'live' : 'demo');
    setChip(
      savantChip,
      res.savantAvailable ? 'SAVANT: LIVE' : 'SAVANT: N/A',
      res.savantAvailable ? 'live' : 'demo'
    );
  } else {
    const st = res.status;
    setChip(snapChip, `SNAP: ${st.toUpperCase().replace('-', ' ')}`, st);
    setChip(savantChip, `SAVANT: ${st.toUpperCase().replace('-', ' ')}`, st);
  }
}

/** Both hangar + settings chips reflect the same credential state. */
function setDemoKeyChips(): void {
  setChip(els.chipSnapStatus, 'SNAP: DEMO', 'demo');
  setChip(els.chipSavantStatus, 'SAVANT: DEMO', 'demo');
  setChip(els.settingsSnapChip, 'SNAP: DEMO', 'demo');
  setChip(els.settingsSavantChip, 'SAVANT: DEMO', 'demo');
}

function setUnverifiedKeyChips(): void {
  setChip(els.chipSnapStatus, 'SNAP: UNVERIFIED', 'unverified');
  setChip(els.chipSavantStatus, 'SAVANT: UNVERIFIED', 'unverified');
  setChip(els.settingsSnapChip, 'SNAP: UNVERIFIED', 'unverified');
  setChip(els.settingsSavantChip, 'SAVANT: UNVERIFIED', 'unverified');
}

function mirrorVerifyChips(res: KeyVerificationResult): void {
  applyVerifyResultToChips(res, els.chipSnapStatus, els.chipSavantStatus);
  applyVerifyResultToChips(res, els.settingsSnapChip, els.settingsSavantChip);
}

// ---------------------------------------------------------------------------
// API key verification (shared by hangar + settings)
// ---------------------------------------------------------------------------

async function runVerify(opts: {
  keyInput: HTMLInputElement;
  statusMsg: HTMLElement;
  snapChip: HTMLElement;
  savantChip: HTMLElement;
}): Promise<void> {
  const key = opts.keyInput.value.trim();
  if (!key) {
    opts.statusMsg.textContent = 'PASTE A SUBQ API KEY FIRST';
    opts.statusMsg.className = 'status-line warn';
    return;
  }
  opts.statusMsg.textContent = 'VERIFYING...';
  opts.statusMsg.className = 'status-line';
  const res = await verifySubQKey(key);
  lastVerifyResult = res;
  if (res.ok) lastVerifiedKey = key;
  setApiKey(key);
  opts.statusMsg.textContent = res.message;
  opts.statusMsg.className = `status-line ${res.ok ? 'live' : res.status === 'early-access' ? 'warn' : 'error'}`;
  applyVerifyResultToChips(res, opts.snapChip, opts.savantChip);
  // Mirror into HUD snap pill via engine credentials.
  engine?.setSubQCredentials(getApiKey(), res.snapAvailable, res.savantAvailable);
}

// ---------------------------------------------------------------------------
// Mode cards + checkpoint banner
// ---------------------------------------------------------------------------

function refreshModeCards(): void {
  els.modeCardLite.classList.toggle('selected', selectedMode === 'lite');
  els.modeCardLite.setAttribute('aria-pressed', String(selectedMode === 'lite'));
  els.modeCardTrue4m.classList.toggle('selected', selectedMode === 'true4m');
  els.modeCardTrue4m.setAttribute('aria-pressed', String(selectedMode === 'true4m'));
  if (engine) {
    engine.setGameMode(selectedMode);
    engine.refreshRankWidget();
  }
  els.modeBadge.textContent = selectedMode === 'true4m' ? 'TRUE 4M · REAL x1' : 'LITE MODE';
}

function refreshCheckpointBanner(): void {
  const cp = loadCheckpoint();
  if (selectedMode === 'true4m' && cp) {
    els.checkpointBanner.hidden = false;
    const mins = Math.floor(cp.runTime / 60);
    const secs = Math.floor(cp.runTime % 60);
    els.checkpointInfo.textContent =
      `TRUE 4M CHECKPOINT — ${formatTokensLocal(cp.realTokens)} REAL TOKENS · ` +
      `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')} · ` +
      `WAVE ${cp.wave} · ${cp.bossesDefeated.length}/3 BOSSES`;
  } else {
    els.checkpointBanner.hidden = true;
  }
}

// ---------------------------------------------------------------------------
// Launch flow
// ---------------------------------------------------------------------------

interface LaunchCredentials {
  key: string;
  snapAvailable: boolean;
  savantAvailable: boolean;
}

/**
 * Resolves the SubQ credentials to launch with:
 *  - empty key            -> clean OFFLINE DEMO, zero network calls;
 *  - already-verified key -> instant launch, no re-check;
 *  - unverified key       -> automatic GET /v1/models verification.
 *    `offline` (network unreachable) degrades to OFFLINE DEMO; `invalid-key`,
 *    `early-access` and `error` BLOCK the launch so the pilot can fix or
 *    clear the key. Returns null when the launch is blocked.
 */
async function ensureLaunchCredentials(): Promise<LaunchCredentials | null> {
  const key = els.setupApiKey.value.trim();
  const launchBtn = els.btnLaunchMission;
  const prevLabel = launchBtn.textContent;

  if (key.length === 0) {
    setApiKey('');
    lastVerifiedKey = '';
    lastVerifyResult = null;
    setDemoKeyChips();
    els.keyStatusMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
    els.keyStatusMsg.className = 'status-line';
    els.settingsKeyMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
    els.settingsKeyMsg.className = 'status-line';
    return { key: '', snapAvailable: false, savantAvailable: false };
  }

  if (key === lastVerifiedKey && lastVerifyResult?.ok) {
    setApiKey(key);
    mirrorVerifyChips(lastVerifyResult);
    return {
      key,
      snapAvailable: lastVerifyResult.snapAvailable,
      savantAvailable: lastVerifyResult.savantAvailable
    };
  }

  launchBtn.textContent = 'VERIFYING KEY...';
  launchBtn.disabled = true;
  els.keyStatusMsg.textContent = 'VERIFYING KEY...';
  els.keyStatusMsg.className = 'status-line';
  try {
    const res = await verifySubQKey(key);
    lastVerifyResult = res;
    mirrorVerifyChips(res);

    if (res.ok) {
      lastVerifiedKey = key;
      setApiKey(key);
      els.keyStatusMsg.textContent = res.message;
      els.keyStatusMsg.className = 'status-line live';
      els.settingsKeyMsg.textContent = res.message;
      els.settingsKeyMsg.className = 'status-line live';
      return { key, snapAvailable: res.snapAvailable, savantAvailable: res.savantAvailable };
    }

    if (res.status === 'offline') {
      setApiKey('');
      lastVerifiedKey = '';
      lastVerifyResult = null;
      setDemoKeyChips();
      const msg = 'SubQ API unreachable — launching in OFFLINE DEMO';
      els.keyStatusMsg.textContent = msg;
      els.keyStatusMsg.className = 'status-line warn';
      els.settingsKeyMsg.textContent = msg;
      els.settingsKeyMsg.className = 'status-line warn';
      toast(msg);
      return { key: '', snapAvailable: false, savantAvailable: false };
    }

    // invalid-key / early-access / error — never launch with a broken key.
    const code =
      res.status === 'invalid-key'
        ? `INVALID KEY (${res.httpStatus ?? 401})`
        : res.status === 'early-access'
          ? `EARLY ACCESS (${res.httpStatus ?? 'LOCKED'})`
          : `KEY CHECK FAILED (HTTP ${res.httpStatus ?? 'ERR'})`;
    els.keyStatusMsg.textContent = `${code} — fix your key or click CLEAR to play Offline Demo`;
    els.keyStatusMsg.className = 'status-line error';
    els.settingsKeyMsg.textContent = res.message;
    els.settingsKeyMsg.className = 'status-line error';
    els.setupApiKey.focus();
    return null;
  } finally {
    launchBtn.textContent = prevLabel;
    launchBtn.disabled = false;
  }
}

async function tryLaunch(lang?: Lang): Promise<void> {
  if (launchingInProgress) return;
  if (lang) selectedLang = lang;
  const check = validateNickname(els.setupNickname.value);
  if (!check.ok) {
    els.nickError.textContent = check.error;
    els.setupNickname.focus();
    return;
  }
  els.nickError.textContent = '';
  launchingInProgress = true;
  try {
    const creds = await ensureLaunchCredentials();
    if (!creds) return;

    setNickname(check.nick);
    setGameMode(selectedMode);

    engine?.setGameMode(selectedMode);
    engine?.setNickname(check.nick);
    engine?.setLang(selectedLang);
    engine?.setKeyboardMode(kbd?.getMode() ?? 'native');
    engine?.setTheme(currentTheme);
    engine?.setSubQCredentials(creds.key, creds.snapAvailable, creds.savantAvailable);
    hideHarnessBanner();

    hideOverlay(els.prestartOverlay);
    hideOverlay(els.gameOverOverlay);
    hideOverlay(els.callsignOverlay);
    hideOverlay(els.certOverlay);
    engine?.launch();
  } finally {
    launchingInProgress = false;
  }
}

// ---------------------------------------------------------------------------
// Game over / victory / certificate
// ---------------------------------------------------------------------------

function onGameOver(): void {
  if (!engine) return;
  const s = engine.state;
  els.goTokens.textContent = formatTokensLocal(s.tokens);
  els.goRealTokens.textContent = formatTokensLocal(s.realTokens);
  els.goTime.textContent = formatTime(s.runTime);
  els.goRank.textContent = engine.getPeakRankCode();
  const cp = loadCheckpoint();
  if (s.gameMode === 'true4m' && cp) {
    els.btnResumeFromGameOver.hidden = false;
  } else {
    els.btnResumeFromGameOver.hidden = true;
  }
  showOverlay(els.gameOverOverlay);
}

function getCallsign(): string {
  return els.callsignSlots.map((s) => (s.value || '_').toUpperCase()).join('');
}

function renderLeaderboard(): void {
  els.tabPc.classList.toggle('active', lbLeague === 'PC');
  els.tabMob.classList.toggle('active', lbLeague === 'MOBILE');
  const mode = engine?.getGameMode() ?? selectedMode;
  const entries = listLeaderboard(lbLeague, mode);
  els.lbList.innerHTML = '';
  entries.slice(0, 5).forEach((row, i) => {
    const el = document.createElement('div');
    el.className = `lb-row${row.me ? ' me' : ''}`;
    el.innerHTML = `<span>#${i + 1} ${row.name}</span><span>${formatTime(row.time)} · ${row.rank}</span>`;
    els.lbList.appendChild(el);
  });
  if (entries.length === 0) {
    els.lbList.innerHTML = '<div class="lb-empty">LOCAL LEADERBOARD WILL POPULATE AFTER SAVANT VERDICT</div>';
  }
}

function shipStageForTokens(tokens: number): number {
  if (tokens >= 3_200_000) return 5;
  if (tokens >= 1_800_000) return 4;
  if (tokens >= 800_000) return 3;
  if (tokens >= 200_000) return 2;
  return 1;
}

function certParams(isCrash: boolean): CertificateParams {
  const s = engine?.state;
  const tokens = s?.tokens ?? 0;
  return {
    isCrash,
    theme: currentTheme,
    isTouchDevice,
    activeLang: s?.lang ?? selectedLang,
    gameMode: engine?.getGameMode() ?? selectedMode,
    nickname: s?.nickname ?? 'ANON',
    callsign: getCallsign(),
    runTime: engine?.getRunTime() ?? 0,
    peakRankCode: engine?.getPeakRankCode() ?? 'D',
    tokens,
    realTokens: s?.realTokens ?? 0,
    shipStage: shipStageForTokens(tokens),
    bossesDefeated: null,
    typedWords: s?.typedWords ?? [],
    savantVerdict: s?.savantResult ?? null,
    harnessWaves: engine?.getHarnessStats().harnessWavesCompleted ?? 0,
    duplicatedWords: s?.totalDuplicatedWords ?? 0
  };
}

function openCertificate(isCrash = false): void {
  if (!engine) return;
  const s = engine.state;
  s.runMode = 'cert';
  hideOverlay(els.callsignOverlay);
  hideOverlay(els.gameOverOverlay);
  hideOverlay(els.prestartOverlay);
  const result = generateCertificatePNG(certParams(isCrash));
  lastCertDataUrl = result.dataUrl;
  lastXPostText = result.xPostText;
  els.certPreviewImg.src = lastCertDataUrl;
  const savant = s.savantResult;
  els.certMetaSummary.textContent = savant
    ? `${savant.fallback ? 'OFFLINE FALLBACK' : 'VERIFIED BY SUBQ SAVANT'} · ${savant.model} · ${formatTokensLocal(
        engine.getGameMode() === 'true4m' ? s.realTokens : s.tokens
      )} TOKENS`
    : 'AWAITING SUBQ SAVANT FLIGHT RECORDER DATA';
  showOverlay(els.certOverlay);
}

function downloadDataUrl(url: string, filename: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function copyTextToClipboard(text: string, okMsg: string): Promise<void> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast(okMsg);
      return;
    }
  } catch {
    /* fall through to textarea */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    toast(okMsg);
  } catch {
    toast('COPY FAILED — SELECT MANUALLY');
  }
  ta.remove();
}

async function copyXPost(): Promise<void> {
  await copyTextToClipboard(lastXPostText, 'X POST COPIED TO CLIPBOARD!');
}

// ---------------------------------------------------------------------------
// Victory / Savant decode flow
// ---------------------------------------------------------------------------

function onVictory(): void {
  if (!engine) return;
  // Prefill callsign slots from pilot nickname.
  const nick = (engine.state.nickname || 'ANON').toUpperCase().replace(/[^A-Z0-9_]/g, '');
  const padded = (nick + '_____').slice(0, 5).split('');
  els.callsignSlots.forEach((slot, i) => {
    slot.value = padded[i] === '_' ? '' : padded[i];
  });

  showOverlay(els.callsignOverlay);
  decodeReady = false;
  els.btnPrintCert.disabled = true;
  els.btnPrintCert.textContent = 'DECODING 4M LOG...';
  els.savantStatusBadge.textContent = 'SAVANT: DECODING';
  els.savantStatusBadge.className = 'status-chip busy';
  els.decodePct.textContent = '0%';
  els.decodeBar.style.width = '0%';
  renderLeaderboard();

  // Kick off Savant analysis in the background; animate decode bar until done.
  const apiKey = getApiKey().trim();
  const payload = engine.buildBlackBoxPayload();
  const startedAt = performance.now();

  const savantPromise: Promise<SavantVerdict> = apiKey
    ? analyzeBlackBoxWithSavant(apiKey, payload)
    : Promise.resolve(buildFallbackVerdict(payload, 'no api key'));

  // Animate decode bar; resolve immediately when Savant responds.
  let pct = 0;
  let done = false;
  const finish = (verdict: SavantVerdict) => {
    if (done) return;
    done = true;
    engine?.setSavantResult(verdict);
    pct = 100;
    els.decodePct.textContent = '100%';
    els.decodeBar.style.width = '100%';
    decodeReady = true;
    els.btnPrintCert.disabled = false;
    els.btnPrintCert.textContent = 'PRINT 1200×675 CERTIFICATE [ENTER]';
    els.savantStatusBadge.textContent = verdict.fallback
      ? 'SAVANT: OFFLINE FALLBACK'
      : 'SAVANT: LIVE';
    els.savantStatusBadge.className = `status-chip ${verdict.fallback ? 'demo' : 'live'}`;
    els.savantDecodeLabel.textContent = verdict.fallback
      ? 'LOCAL FLIGHT RECORDER ANALYSIS'
      : 'SUBQ SAVANT DECODED YOUR 4M BLACK BOX';
    // Register leaderboard entry with the final callsign.
    addLeaderboardEntry({
      name: getCallsign(),
      time: engine?.getRunTime() ?? payload.runTime,
      rank: engine?.getPeakRankCode() ?? 'D',
      league: lbLeague,
      mode: engine?.getGameMode() ?? selectedMode,
      me: true
    });
    renderLeaderboard();
  };

  savantPromise.then(finish).catch(() => {
    finish(buildFallbackVerdict(payload, 'savant error'));
  });

  const iv = setInterval(() => {
    if (done) {
      clearInterval(iv);
      return;
    }
    // Ease toward 92% while waiting; snap to 100 on resolve.
    const elapsed = (performance.now() - startedAt) / 1000;
    const target = Math.min(92, 8 + elapsed * 14);
    pct = Math.min(target, pct + 4 + Math.random() * 5);
    els.decodePct.textContent = `${Math.round(pct)}%`;
    els.decodeBar.style.width = `${pct}%`;
  }, 120);
}

// ---------------------------------------------------------------------------
// SubQ Harness banner + OST track label
// ---------------------------------------------------------------------------

let harnessBannerTimer: number | null = null;

function syncSnapToggles(checked: boolean): void {
  els.setupSnapToggle.checked = checked;
  els.settingsSnapToggle.checked = checked;
}

function showHarnessBanner(directive: HarnessDirective): void {
  els.harnessSource.textContent =
    directive.source === 'savant-live'
      ? 'SUBQ HARNESS [LIVE SAVANT]'
      : 'SUBQ HARNESS [SIM]';
  els.harnessFormation.textContent = `FORMATION: ${(directive.formation ?? 'phalanx').toUpperCase()}`;
  const taunt = (directive.taunt ?? '').trim();
  els.harnessTaunt.textContent = taunt ? `“${taunt}”` : '';
  els.harnessBanner.classList.add('visible');
  if (harnessBannerTimer !== null) window.clearTimeout(harnessBannerTimer);
  harnessBannerTimer = window.setTimeout(() => {
    els.harnessBanner.classList.remove('visible');
    harnessBannerTimer = null;
  }, 5200);
}

function hideHarnessBanner(): void {
  if (harnessBannerTimer !== null) {
    window.clearTimeout(harnessBannerTimer);
    harnessBannerTimer = null;
  }
  els.harnessBanner.classList.remove('visible');
}

function syncOstTrackLabel(): void {
  const track = engine?.getAudioTrack?.() ?? 'waves';
  els.ostTrackLabel.textContent = track === 'waves' ? 'OST' : track.toUpperCase();
}

// ---------------------------------------------------------------------------
// Keyboard height calibration
// ---------------------------------------------------------------------------

function syncKbdHeightLabels(px: number): void {
  els.preHeightVal.textContent = `${px}px`;
  els.popHeightVal.textContent = `${px}px`;
  els.preSlider.value = String(px);
  els.popSlider.value = String(px);
}

function applyKbdHeight(px: number): void {
  const clamped = Math.max(140, Math.min(340, Math.round(px)));
  // kbd.setHeight persists + fires onHeightChange -> syncKbdHeightLabels.
  kbd?.setHeight(clamped);
  if (!kbd) {
    setKbdHeight(clamped);
    syncKbdHeightLabels(clamped);
  }
}

// ---------------------------------------------------------------------------
// Keyboard mode toggle
// ---------------------------------------------------------------------------

function syncKbdModeUI(mode: 'docked' | 'native'): void {
  const docked = mode === 'docked';
  els.btnKbdMode.textContent = docked ? 'DOCKED' : 'NATIVE';
  els.preKbdToggle.textContent = docked ? 'KBD: DOCKED' : 'KBD: NATIVE';
  els.appShell.classList.toggle('docked-mode', docked);
  // Expose the mode for CSS and hide the hangar height-calibration block
  // in native mode (it only affects the docked keyboard, and on desktop
  // it pushed the Pre-Start Hangar card past the bottom of the fold).
  els.appShell.dataset.kbdMode = mode;
  const calibBox = document.getElementById('preCalibBox');
  if (calibBox) calibBox.hidden = !docked;
}

function toggleKbdMode(): void {
  kbd?.toggleMode(); // onModeChange handler syncs UI + engine
}

function applyKbdMode(mode: 'docked' | 'native'): void {
  kbd?.setMode(mode);
  engine?.setKeyboardMode(mode);
  syncKbdModeUI(mode);
}

// ---------------------------------------------------------------------------
// Settings modal
// ---------------------------------------------------------------------------

function openSettings(): void {
  if (!engine) return;
  engine.setPaused(true);
  els.settingsNickname.value = engine.state.nickname === 'ANON' ? '' : engine.state.nickname;
  els.settingsApiKey.value = getApiKey();
  els.settingsKeyMsg.textContent = lastVerifyResult?.message ?? 'OPTIONAL · OFFLINE DEMO';
  applyVerifyResultToChips(
    lastVerifyResult ?? {
      ok: false, status: 'offline', httpStatus: null,
      snapAvailable: false, savantAvailable: false, models: [],
      message: 'OPTIONAL · OFFLINE DEMO', latencyMs: 0
    },
    els.settingsSnapChip,
    els.settingsSavantChip
  );
  showOverlay(els.settingsOverlay);
  setTimeout(() => els.settingsNickname.focus(), 30);
}

async function closeSettings(): Promise<void> {
  // Persist nickname + key edits.
  const nick = els.settingsNickname.value.trim();
  if (nick) {
    const check = validateNickname(nick);
    if (check.ok) {
      setNickname(check.nick);
      engine?.setNickname(check.nick);
      els.pilotChip.textContent = `PILOT: ${check.nick}`;
      els.setupNickname.value = check.nick;
    }
  }
  const key = els.settingsApiKey.value.trim();
  setApiKey(key);
  els.setupApiKey.value = key;
  if (key.length === 0) {
    // Empty key -> clean OFFLINE DEMO, no network calls.
    lastVerifiedKey = '';
    lastVerifyResult = null;
    setDemoKeyChips();
    els.keyStatusMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
    els.keyStatusMsg.className = 'status-line';
    els.settingsKeyMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
    els.settingsKeyMsg.className = 'status-line';
    engine?.setSubQCredentials('', false, false);
  } else if (key === lastVerifiedKey && lastVerifyResult?.ok) {
    mirrorVerifyChips(lastVerifyResult);
    engine?.setSubQCredentials(
      key,
      lastVerifyResult.snapAvailable,
      lastVerifyResult.savantAvailable
    );
  } else {
    // Non-empty unverified key -> auto-verify before closing.
    els.settingsKeyMsg.textContent = 'VERIFYING KEY...';
    els.settingsKeyMsg.className = 'status-line';
    const res = await verifySubQKey(key);
    lastVerifyResult = res;
    if (res.ok) lastVerifiedKey = key;
    mirrorVerifyChips(res);
    const cls = `status-line ${res.ok ? 'live' : res.status === 'early-access' ? 'warn' : 'error'}`;
    els.settingsKeyMsg.textContent = res.message;
    els.settingsKeyMsg.className = cls;
    els.keyStatusMsg.textContent = res.message;
    els.keyStatusMsg.className = cls;
    engine?.setSubQCredentials(
      res.ok ? key : '',
      res.ok ? res.snapAvailable : false,
      res.ok ? res.savantAvailable : false
    );
  }
  hideOverlay(els.settingsOverlay);
  engine?.setPaused(false);
}

// ---------------------------------------------------------------------------
// Debug mode + hooks
// ---------------------------------------------------------------------------

const debugMode = new URLSearchParams(window.location.search).get('debug') === '1';
if (debugMode) {
  document.body.classList.add('debug-mode');
}

function wireDebugButtons(): void {
  if (!debugMode || !engine) return;
  const on = (id: string, fn: () => void) => {
    const el = document.getElementById(id);
    el?.addEventListener('click', fn);
  };
  on('btnBossSol', () => engine?.jumpToBoss('sol'));
  on('btnBossOpus', () => engine?.jumpToBoss('opus'));
  on('btnBossSubq', () => engine?.jumpToBoss('subq'));
  on('btnOutro', () => engine?.triggerOutro());
  on('btnCert', () => {
    if (engine && engine.state.runMode === 'playing') {
      engine.state.runMode = 'cert';
    }
    openCertificate(false);
  });
  on('btnAdd500k', () => {
    if (engine) engine.setTokens(engine.state.tokens + 500_000);
  });
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

function boot(): void {
  // Load persisted settings.
  const savedNick = getNickname();
  if (savedNick) els.setupNickname.value = savedNick;
  const savedKey = getApiKey();
  if (savedKey) els.setupApiKey.value = savedKey;
  selectedMode = getGameMode();
  setGameMode(selectedMode);
  refreshModeCards();
  refreshCheckpointBanner();

  // Pilot chip
  els.pilotChip.textContent = `PILOT: ${savedNick || 'ANON'}`;

  // Theme
  currentTheme = 'obsidian';
  document.documentElement.setAttribute('data-theme', currentTheme);
  els.btnTheme.textContent = 'OBS';

  // OST
  els.btnOst.classList.toggle('active', audioEngine.ostOn);

  // Keyboard height
  const kbdH = getKbdHeight();
  document.documentElement.style.setProperty('--kbd-height', `${kbdH}px`);
  syncKbdHeightLabels(kbdH);

  // Docked keyboard controller
  kbd = createDockedKeyboard(els.dockedKbd, {
    getValue: () => els.wordInput.value,
    setValue: (v: string) => {
      els.wordInput.value = v;
      engine?.notifyDockedInput();
    },
    submit: (text: string, finish: boolean) => {
      engine?.submitInput(text, finish);
    },
    isActive: () => engine?.isInputActive() ?? true,
    isModalOpen: () => isAnyOverlayOpen(),
    getLang: () => engine?.state.lang ?? selectedLang,
    onLangChange: (lang: Lang) => {
      selectedLang = lang;
      engine?.setLang(lang);
    },
    onChar: () => audioEngine.keyTick(els.wordInput.value.length),
    onBackspace: () => engine?.notifyDockedInput(),
    tick: (len: number) => audioEngine.keyTick(len),
    onModeChange: (mode) => {
      engine?.setKeyboardMode(mode);
      syncKbdModeUI(mode);
    },
    onHeightChange: (px: number) => {
      document.documentElement.style.setProperty('--kbd-height', `${px}px`);
      syncKbdHeightLabels(px);
    }
  });

  // Engine
  const config: EngineConfig = {
    canvas: els.gameCanvas,
    wordInput: els.wordInput,
    playfield: els.playfieldWrap,
    appShell: els.appShell,
    getApiKey: () => getApiKey(),
    getKeyboardMode: () => kbd?.getMode() ?? 'native',
    isModalOpen: () => isAnyOverlayOpen(),
    onLaunchRequest: (lang: Lang) => {
      selectedLang = lang;
      tryLaunch(lang);
    },
    onGameOver,
    onVictory,
    onHarnessDirective: (directive: HarnessDirective) => {
      showHarnessBanner(directive);
    },
    onBossTrack: () => {
      syncOstTrackLabel();
    }
  };
  engine = createGameEngine(config);
  engine.setGameMode(selectedMode);
  engine.setNickname(savedNick || 'ANON');
  engine.setTheme(currentTheme);
  engine.setKeyboardMode(kbd.getMode());
  engine.setSubQCredentials(
    getApiKey(),
    lastVerifyResult?.snapAvailable ?? false,
    lastVerifyResult?.savantAvailable ?? false
  );

  // Initial keyboard mode (touch -> docked)
  applyKbdMode(isTouchDevice ? 'docked' : 'native');

  // Snap Word Check — strictly opt-in, OFF by default (persisted).
  const snapOn = loadSnapEnabled();
  syncSnapToggles(snapOn);
  engine.setSnapEnabled(snapOn);
  const onSnapToggle = () => {
    const on = els.setupSnapToggle.checked || els.settingsSnapToggle.checked;
    syncSnapToggles(on);
    engine?.setSnapEnabled(on);
  };
  els.setupSnapToggle.addEventListener('change', () => {
    syncSnapToggles(els.setupSnapToggle.checked);
    onSnapToggle();
  });
  els.settingsSnapToggle.addEventListener('change', () => {
    syncSnapToggles(els.settingsSnapToggle.checked);
    onSnapToggle();
  });

  // OST track label + harness banner reset
  syncOstTrackLabel();
  hideHarnessBanner();

  wireDebugButtons();

  // ---- Hangar wiring ----
  els.setupNickname.addEventListener('input', () => {
    els.nickError.textContent = '';
  });

  // Mode cards
  els.modeCardLite.addEventListener('click', () => {
    selectedMode = 'lite';
    setGameMode('lite');
    refreshModeCards();
    refreshCheckpointBanner();
  });
  els.modeCardTrue4m.addEventListener('click', () => {
    selectedMode = 'true4m';
    setGameMode('true4m');
    refreshModeCards();
    refreshCheckpointBanner();
  });

  // API key visibility toggles
  const bindKeyVis = (input: HTMLInputElement, btn: HTMLElement) => {
    btn.addEventListener('click', () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'HIDE' : 'SHOW';
    });
  };
  bindKeyVis(els.setupApiKey, els.btnToggleKeyVis);
  bindKeyVis(els.settingsApiKey, els.btnSettingsToggleVis);

  // Editing either key field invalidates the cached verification result —
  // the next launch re-verifies (or falls back to OFFLINE DEMO).
  const bindKeyInvalidation = (input: HTMLInputElement) => {
    input.addEventListener('input', () => {
      const v = input.value.trim();
      if (v === lastVerifiedKey && lastVerifyResult?.ok) return;
      lastVerifyResult = null;
      if (v) {
        setUnverifiedKeyChips();
        els.keyStatusMsg.textContent = 'UNVERIFIED — WILL CHECK ON LAUNCH';
        els.keyStatusMsg.className = 'status-line warn';
        els.settingsKeyMsg.textContent = 'UNVERIFIED — WILL CHECK ON LAUNCH';
        els.settingsKeyMsg.className = 'status-line warn';
      } else {
        lastVerifiedKey = '';
        setDemoKeyChips();
        els.keyStatusMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
        els.keyStatusMsg.className = 'status-line';
        els.settingsKeyMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
        els.settingsKeyMsg.className = 'status-line';
      }
    });
  };
  bindKeyInvalidation(els.setupApiKey);
  bindKeyInvalidation(els.settingsApiKey);

  // Verify / clear (hangar)
  els.btnVerifyKey.addEventListener('click', () =>
    runVerify({
      keyInput: els.setupApiKey,
      statusMsg: els.keyStatusMsg,
      snapChip: els.chipSnapStatus,
      savantChip: els.chipSavantStatus
    })
  );
  els.btnClearKey.addEventListener('click', () => {
    els.setupApiKey.value = '';
    clearApiKey();
    lastVerifiedKey = '';
    lastVerifyResult = null;
    els.keyStatusMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
    els.keyStatusMsg.className = 'status-line';
    setChip(els.chipSnapStatus, 'SNAP: DEMO', 'demo');
    setChip(els.chipSavantStatus, 'SAVANT: DEMO', 'demo');
    engine?.setSubQCredentials('', false);
  });

  // Settings modal verify/clear
  els.btnSettingsVerify.addEventListener('click', () =>
    runVerify({
      keyInput: els.settingsApiKey,
      statusMsg: els.settingsKeyMsg,
      snapChip: els.settingsSnapChip,
      savantChip: els.settingsSavantChip
    })
  );
  els.btnSettingsClear.addEventListener('click', () => {
    els.settingsApiKey.value = '';
    clearApiKey();
    lastVerifiedKey = '';
    lastVerifyResult = null;
    els.settingsKeyMsg.textContent = 'OPTIONAL · OFFLINE DEMO';
    els.settingsKeyMsg.className = 'status-line';
    setChip(els.settingsSnapChip, 'SNAP: DEMO', 'demo');
    setChip(els.settingsSavantChip, 'SAVANT: DEMO', 'demo');
    engine?.setSubQCredentials('', false);
  });

  // Checkpoint buttons — resume goes through the same nickname validation +
  // auto key verification as a fresh launch.
  els.btnResumeCheckpoint.addEventListener('click', () => {
    void (async () => {
      if (!engine || launchingInProgress) return;
      const check = validateNickname(els.setupNickname.value);
      if (!check.ok) {
        els.nickError.textContent = check.error;
        els.setupNickname.focus();
        return;
      }
      els.nickError.textContent = '';
      launchingInProgress = true;
      try {
        const creds = await ensureLaunchCredentials();
        if (!creds) return;
        engine.setGameMode('true4m');
        selectedMode = 'true4m';
        setGameMode('true4m');
        refreshModeCards();
        setNickname(check.nick);
        engine.setNickname(check.nick);
        engine.setSubQCredentials(creds.key, creds.snapAvailable, creds.savantAvailable);
        hideOverlay(els.prestartOverlay);
        if (!engine.resumeFromCheckpoint()) {
          engine.launch();
        }
      } finally {
        launchingInProgress = false;
      }
    })();
  });
  els.btnResetCheckpoint.addEventListener('click', () => {
    clearCheckpoint();
    if (engine) engine.clearSavedCheckpoint();
    refreshCheckpointBanner();
    toast('CHECKPOINT CLEARED');
  });

  // Launch button
  els.btnLaunchMission.addEventListener('click', () => {
    const raw = els.setupNickname.value.trim();
    if (!raw) {
      // No nickname typed — focus the field and show the error.
      els.nickError.textContent = `ENTER A NICKNAME (${NICKNAME_MIN_LEN}-${NICKNAME_MAX_LEN} CHARS)`;
      els.setupNickname.focus();
      return;
    }
    tryLaunch();
  });

  // Prestart keyboard toggle + height calibration
  els.preKbdToggle.addEventListener('click', toggleKbdMode);
  els.btnKbdMode.addEventListener('click', toggleKbdMode);
  els.btnKbdHeight.addEventListener('click', () => {
    els.kbdHeightPopover.classList.toggle('open');
  });

  els.preSlider.addEventListener('input', () => applyKbdHeight(Number(els.preSlider.value)));
  els.popSlider.addEventListener('input', () => applyKbdHeight(Number(els.popSlider.value)));
  els.preMinus.addEventListener('click', () => applyKbdHeight((kbd?.getHeight() ?? getKbdHeight()) - 10));
  els.prePlus.addEventListener('click', () => applyKbdHeight((kbd?.getHeight() ?? getKbdHeight()) + 10));
  els.popMinus.addEventListener('click', () => applyKbdHeight((kbd?.getHeight() ?? getKbdHeight()) - 10));
  els.popPlus.addEventListener('click', () => applyKbdHeight((kbd?.getHeight() ?? getKbdHeight()) + 10));

  // ---- HUD toggles ----
  els.btnPilotSettings.addEventListener('click', openSettings);
  els.btnSettingsClose.addEventListener('click', () => {
    void closeSettings();
  });
  els.settingsOverlay.addEventListener('click', (e) => {
    if (e.target === els.settingsOverlay) void closeSettings();
  });

  els.btnOst.addEventListener('click', () => {
    const on = audioEngine.toggleOST();
    els.btnOst.classList.toggle('active', on);
    syncOstTrackLabel();
  });

  els.btnTheme.addEventListener('click', () => {
    currentTheme = currentTheme === 'obsidian' ? 'paper' : 'obsidian';
    document.documentElement.setAttribute('data-theme', currentTheme);
    engine?.setTheme(currentTheme);
    els.btnTheme.textContent = currentTheme === 'obsidian' ? 'OBS' : 'PPR';
  });

  // ---- Game over ----
  els.btnRetry.addEventListener('click', () => {
    hideOverlay(els.gameOverOverlay);
    // Fresh run with same mode/nickname/key.
    tryLaunch();
  });
  els.btnResumeFromGameOver.addEventListener('click', () => {
    if (!engine) return;
    hideOverlay(els.gameOverOverlay);
    if (!engine.resumeFromCheckpoint()) {
      toast('NO CHECKPOINT — STARTING FRESH');
      tryLaunch();
    }
  });
  els.btnCrashPng.addEventListener('click', () => {
    const result = generateCertificatePNG(certParams(true));
    downloadDataUrl(result.dataUrl, 'contextmaxx-crash-blackbox.png');
  });

  // ---- Callsign ----
  els.callsignSlots.forEach((slot, idx) => {
    slot.addEventListener('input', () => {
      slot.value = slot.value.toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 1);
      renderLeaderboard();
      if (slot.value && idx < els.callsignSlots.length - 1) {
        els.callsignSlots[idx + 1].focus();
      }
    });
    slot.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !slot.value && idx > 0) {
        els.callsignSlots[idx - 1].focus();
      }
    });
  });
  els.tabPc.addEventListener('click', () => {
    lbLeague = 'PC';
    renderLeaderboard();
  });
  els.tabMob.addEventListener('click', () => {
    lbLeague = 'MOBILE';
    renderLeaderboard();
  });
  els.btnPrintCert.addEventListener('click', () => {
    if (decodeReady) openCertificate(false);
  });

  // ---- Certificate ----
  els.btnDownloadPng.addEventListener('click', () => {
    if (lastCertDataUrl) downloadDataUrl(lastCertDataUrl, 'contextmaxx-4m-certificate.png');
  });
  els.btnCopyX.addEventListener('click', () => {
    void copyXPost();
  });
  els.btnCopyUsdt.addEventListener('click', () => {
    const addr = els.usdtAddress.textContent?.trim() ?? '';
    if (addr) void copyTextToClipboard(addr, 'USDT TRC20 ADDRESS COPIED!');
  });
  els.btnPlayAgain.addEventListener('click', () => {
    hideOverlay(els.certOverlay);
    engine?.returnToPrestart();
    showOverlay(els.prestartOverlay);
    refreshCheckpointBanner();
  });

  // ---- Global keys ----
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      if (els.gameOverOverlay.classList.contains('active')) {
        els.btnRetry.click();
      } else if (els.callsignOverlay.classList.contains('active') && decodeReady) {
        openCertificate(false);
      }
    }
    if (e.key === 'Escape') {
      if (els.settingsOverlay.classList.contains('active')) void closeSettings();
      else if (els.kbdHeightPopover.classList.contains('open')) {
        els.kbdHeightPopover.classList.remove('open');
      }
    }
  });

  // ---- Fire button ----
  els.fireBtn.addEventListener('click', () => {
    const v = els.wordInput.value.trim();
    engine?.submitInput(v, !v);
  });

  // Focus locking on playfield clicks is handled inside GameEngine
  // (it skips overlay/editable targets so hangar fields stay clickable).

  // Refresh the НАЧАТЬ/START type-to-start highlight.
  engine.updatePrestartHighlight();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

// ---------------------------------------------------------------------------
// Debug hooks — always exposed, buttons only in ?debug=1
// ---------------------------------------------------------------------------

const debugTarget = {
  getState: () => engine?.getStateSnapshot() ?? null,
  jumpToBoss: (id: 'sol' | 'opus' | 'subq') => engine?.jumpToBoss(id),
  setTokens: (n: number) => engine?.setTokens(n),
  triggerOutro: () => engine?.triggerOutro(),
  triggerVictory: () => {
    if (engine) {
      engine.state.tokens = 4_000_000;
      engine.triggerVictory();
    }
  },
  triggerGameOver: () => engine?.triggerGameOver(),
  fastForwardBossTimer: (sec: number) => engine?.fastForwardBossTimer(sec),
  getCanvasStats: () => engine?.getCanvasStats() ?? null,
  getHarnessStats: () => engine?.getHarnessStats() ?? null,
  getAudioTrack: () => engine?.getAudioTrack() ?? null,
  clearWave: () => engine?.clearWave(),
  debugSpawnDirective: (specialWords: string[], formation?: 'phalanx' | 'pincer' | 'swarm' | 'fortress' | 'chevron') =>
    engine?.debugSpawnDirective(specialWords, formation),
  setSnapEnabled: (v: boolean) => {
    syncSnapToggles(v);
    engine?.setSnapEnabled(v);
  }
};

(window as unknown as { __SUBQ_DEBUG__?: typeof debugTarget }).__SUBQ_DEBUG__ = debugTarget;
