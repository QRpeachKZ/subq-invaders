// 2.5D orthographic voxel renderers + shareable certificate.
// Ported from docs/prototype.html with explicit option bags so the
// renderer stays decoupled from global game state.

import { DEFENSE_GROUPS, INVADER_MATRICES, RANKS, TARGET_TOKENS } from '../game/constants';
import { getBossPacingState } from '../game/balance';
import type {
  ActiveBoss,
  BossId,
  GameMode,
  Invader,
  Lang,
  OutroState,
  SavantVerdict,
  ShipStage,
  Theme,
  WordEntry
} from '../game/types';

// ---------------------------------------------------------------------------
// Palette & formatting helpers
// ---------------------------------------------------------------------------

export interface Palette {
  bg: string;
  grid: string;
  text: string;
  muted: string;
  surface: string;
  border: string;
  cyan: string;
  violet: string;
  magenta: string;
  gold: string;
  orange: string;
  emerald: string;
  crimson: string;
}

export function getPalette(theme: Theme): Palette {
  const dark = theme === 'obsidian';
  return {
    bg: dark ? '#090A0F' : '#F7F7F5',
    grid: dark ? 'rgba(255,255,255,0.045)' : 'rgba(15,17,23,0.06)',
    text: dark ? '#F4F5F8' : '#111318',
    muted: dark ? '#8E95A9' : '#5C6273',
    surface: dark ? '#11131C' : '#FFFFFF',
    border: dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,17,23,0.16)',
    cyan: '#00E5FF',
    violet: '#7C5CFF',
    magenta: '#FF2E93',
    gold: '#FFB800',
    orange: '#FF6B1A',
    emerald: '#10B981',
    crimson: '#EF4444'
  };
}

export function shadeHex(hex: string, factor: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = Math.min(255, Math.max(0, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.min(255, Math.max(0, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.min(255, Math.max(0, Math.round((n & 255) * factor)));
  return `rgb(${r},${g},${b})`;
}

export function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, alpha))})`;
}

export function formatTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const d = Math.floor((sec * 10) % 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${d}`;
}

export function formatTokens(n: number): string {
  return Math.floor(n).toLocaleString('en-US');
}

export function formatWarpCounter(tok: number): string {
  if (tok >= 1_000_000) return `${(tok / 1_000_000).toFixed(2)}M`;
  return `${Math.round(tok / 1000)}K`;
}

function wordLabel(wordObj: WordEntry, lang: Lang): string {
  return lang === 'ru' ? wordObj.ru : wordObj.en;
}

function isAttackPhase(boss: ActiveBoss): boolean {
  return boss.phase === 'attacking' || (boss.phase as string) === 'attack';
}

// ---------------------------------------------------------------------------
// Voxel primitives
// ---------------------------------------------------------------------------

export function drawVoxelBlock(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  depth: number,
  topColor: string
): void {
  const sideColor = shadeHex(topColor, 0.54);
  const rimColor = shadeHex(topColor, 1.24);
  ctx.fillStyle = sideColor;
  ctx.fillRect(x, y + h, w, depth);
  ctx.fillStyle = topColor;
  ctx.fillRect(x, y, w, h);
  ctx.fillStyle = rimColor;
  ctx.fillRect(x, y, w, Math.max(1, h * 0.22));
}

export interface SubQShipOpts {
  x: number;
  y: number;
  stage: ShipStage | number;
  scale: number;
  t: number;
  alpha?: number;
  theme: Theme;
  /** truthy/positive = shield dome visible */
  energyShield?: number | boolean;
  blockShieldActive?: boolean;
  blockShieldFlash?: number;
  counterFlashTimer?: number;
  chargeLen?: number;
  drones?: number;
}

export function drawSubQShip(ctx: CanvasRenderingContext2D, opts: SubQShipOpts): void {
  const { x, y, stage, scale, t } = opts;
  const alpha = opts.alpha ?? 1;
  const pal = getPalette(opts.theme);
  const s = 5.2 * scale;
  const depth = Math.max(2, s * 0.55);
  const shieldOn = Number(opts.energyShield ?? 0) > 0;
  const hull = (opts.counterFlashTimer ?? 0) > 0
    ? pal.gold
    : stage >= 5
      ? pal.gold
      : opts.theme === 'obsidian'
        ? '#E4E7F2'
        : '#1E2436';
  const accent = stage >= 5 ? pal.magenta : pal.cyan;
  const wing = stage >= 4 ? pal.violet : opts.theme === 'obsidian' ? '#94A3B8' : '#475569';

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);

  // Energy shield ring or Stage 4+ holo-ring
  if (shieldOn || stage >= 4) {
    ctx.strokeStyle = shieldOn ? pal.emerald : 'rgba(124,92,255,0.42)';
    ctx.lineWidth = shieldOn ? 2.4 : 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, s * 5.2, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Golden aura ring during ALL-CAPS counter flash / overdrive
  const counterT = opts.counterFlashTimer ?? 0;
  if (counterT > 0 && alpha === 1) {
    const auraPulse = 0.5 + 0.5 * Math.sin(t * 18);
    ctx.save();
    ctx.strokeStyle = pal.gold;
    ctx.globalAlpha = (0.4 + auraPulse * 0.45) * Math.min(1, counterT * 2);
    ctx.lineWidth = 2.4;
    ctx.shadowColor = pal.gold;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(0, 0, s * (5.3 + auraPulse * 0.8), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Persistent hexagonal shield dome while BLOCK/DEFEND is armed
  const blockFlash = opts.blockShieldFlash ?? 0;
  if ((opts.blockShieldActive || blockFlash > 0) && alpha === 1) {
    ctx.save();
    const flash = blockFlash > 0;
    const domeR = s * 6.6;
    const shimmer = 0.75 + 0.25 * Math.sin(t * 7);
    ctx.strokeStyle = flash ? '#FFFFFF' : pal.emerald;
    ctx.fillStyle = flash
      ? 'rgba(255,255,255,0.35)'
      : `rgba(16,185,129,${0.16 * shimmer})`;
    ctx.lineWidth = flash ? 4 : 2.8;
    ctx.shadowColor = flash ? '#FFFFFF' : pal.emerald;
    ctx.shadowBlur = flash ? 16 : 10 * shimmer;
    ctx.beginPath();
    const r = domeR;
    for (let i = 0; i < 6; i++) {
      const ang = (Math.PI / 3) * i - Math.PI / 6;
      const hx = Math.cos(ang) * r;
      const hy = Math.sin(ang) * r;
      if (i === 0) ctx.moveTo(hx, hy);
      else ctx.lineTo(hx, hy);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Honeycomb energy cells inside the dome
    if (!flash) {
      ctx.strokeStyle = `rgba(110,231,183,${0.28 * shimmer})`;
      ctx.lineWidth = 1;
      const cellR = domeR * 0.52;
      for (let ring = 0; ring < 2; ring++) {
        const rr = cellR * (ring === 0 ? 0.55 : 1);
        const sides = ring === 0 ? 1 : 6;
        for (let i = 0; i < sides; i++) {
          const ang = (Math.PI / 3) * i - Math.PI / 6 + ring * 0.5;
          const cx0 = Math.cos(ang) * rr;
          const cy0 = Math.sin(ang) * rr;
          ctx.beginPath();
          for (let k = 0; k <= 6; k++) {
            const a2 = (Math.PI / 3) * k - Math.PI / 6;
            const px = cx0 + Math.cos(a2) * cellR * 0.22;
            const py = cy0 + Math.sin(a2) * cellR * 0.22;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        }
      }
    }
    ctx.restore();
  }

  // Thruster plumes: wide translucent glow + saturated flame + white core
  const flick = 0.75 + Math.sin(t * 28) * 0.25;
  const plumeLen = s * 1.7 * flick;
  const nozzles = [-s * 0.72, s * 0.72];
  for (const nx of nozzles) {
    // Outer glow
    ctx.fillStyle = accent;
    ctx.globalAlpha = alpha * 0.22 * flick;
    ctx.fillRect(nx - s * 0.55, s * 2.05, s * 1.1, plumeLen + s * 0.4);
    // Mid flame (cyan / magenta by stage)
    ctx.globalAlpha = alpha * 0.8 * flick;
    ctx.fillStyle = accent;
    ctx.fillRect(nx - s * 0.3, s * 2.05, s * 0.6, plumeLen);
    // Blazing inner white core
    ctx.globalAlpha = alpha * 0.95;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(nx - s * 0.11, s * 2.05, s * 0.22, plumeLen * 0.72);
    ctx.globalAlpha = alpha;
  }

  if (stage >= 2) {
    drawVoxelBlock(ctx, -s * 3.6, s * 0.2, s * 1.6, s * 1.8, depth, wing);
    drawVoxelBlock(ctx, s * 2.0, s * 0.2, s * 1.6, s * 1.8, depth, wing);
  }
  if (stage >= 4) {
    drawVoxelBlock(ctx, -s * 4.2, -s * 1.4, s * 0.9, s * 2.6, depth, pal.magenta);
    drawVoxelBlock(ctx, s * 3.3, -s * 1.4, s * 0.9, s * 2.6, depth, pal.magenta);
  }

  drawVoxelBlock(ctx, -s * 2.0, -s * 1.0, s * 4.0, s * 3.0, depth, hull);
  drawVoxelBlock(ctx, -s * 1.2, -s * 2.6, s * 2.4, s * 1.8, depth, hull);
  drawVoxelBlock(ctx, -s * 0.9, -s * 0.8, s * 1.8, s * 1.6, depth * 0.7, accent);
  drawVoxelBlock(ctx, s * 0.6, s * 0.8, s * 1.3, s * 1.3, depth * 0.7, pal.magenta);

  const chargeLen = Math.min(12, opts.chargeLen ?? 0);
  if (chargeLen > 0 && alpha === 1) {
    const r = (2.5 + chargeLen * 0.85) * scale;
    const coreX = 0;
    const coreY = -s * 3.2;
    // Plasma charge core
    ctx.fillStyle = pal.cyan;
    ctx.shadowColor = pal.cyan;
    ctx.shadowBlur = 14 + chargeLen * 2;
    ctx.beginPath();
    ctx.arc(coreX, coreY, r, 0, Math.PI * 2);
    ctx.fill();
    // Hot white heart
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(coreX, coreY, r * 0.45, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;

    // Orbiting sparks — count & radius grow with charge
    const sparkCount = 3 + Math.floor(chargeLen / 2);
    const orbitR = r + (5 + chargeLen * 0.7) * scale;
    for (let i = 0; i < sparkCount; i++) {
      const ang = t * (5 + i * 0.7) + i * 2.4;
      const sx = coreX + Math.cos(ang) * orbitR;
      const sy = coreY + Math.sin(ang) * orbitR * 0.55;
      const tw = 0.5 + 0.5 * Math.sin(t * 22 + i * 1.9);
      ctx.fillStyle = i % 3 === 0 ? '#FFFFFF' : pal.magenta;
      ctx.globalAlpha = alpha * (0.45 + tw * 0.55);
      const ss = (1.1 + tw * 1.4) * scale;
      ctx.fillRect(sx - ss / 2, sy - ss / 2, ss, ss);
    }
    ctx.globalAlpha = alpha;
  }

  if (alpha === 1) {
    const totalDrones = Math.min(4, (opts.drones ?? 0) + (stage >= 3 ? 2 : 0));
    for (let i = 0; i < totalDrones; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const tier = Math.floor(i / 2);
      const dx = side * (s * (4.8 + tier * 2.1));
      const dy = -s * 0.5 + Math.sin(t * 4 + i * 1.7) * 4 * scale;
      drawVoxelBlock(ctx, dx - s * 0.65, dy - s * 0.65, s * 1.3, s * 1.3, depth * 0.6, pal.cyan);
    }
  }
  ctx.restore();
}

export interface VoxelInvaderOpts {
  frame: number;
  scale: number;
  dangerY: number;
  cryoTimer?: number;
  time: number;
  theme: Theme;
  activeLang: Lang;
}

export function drawVoxelInvader(
  ctx: CanvasRenderingContext2D,
  inv: Invader,
  opts: VoxelInvaderOpts
): void {
  const { frame, scale, dangerY, time, theme, activeLang } = opts;
  const mat = INVADER_MATRICES[inv.type][frame % INVADER_MATRICES[inv.type].length];
  const vSize = (inv.wordObj ? 5.2 : 4.2) * scale;
  const depth = Math.max(2, vSize * 0.55);
  const rows = mat.length;
  const cols = mat[0].length;
  const bx = inv.x - (cols * vSize) / 2;
  const by = inv.y - (rows * vSize) / 2;

  const inDanger = inv.y > dangerY - 52 * scale;
  let baseColor = inv.wordObj
    ? inv.wordObj.color
    : inv.type === 'octopus'
      ? '#7C5CFF'
      : inv.type === 'crab'
        ? '#00E5FF'
        : '#FF2E93';
  if ((opts.cryoTimer ?? 0) > 0) baseColor = '#38BDF8';
  else if (inDanger && Math.floor(time * 10) % 2 === 0) baseColor = '#EF4444';

  const cryo = (opts.cryoTimer ?? 0) > 0;
  const hitFlash = (inv.hitT ?? 0) > 0;
  const cellColor = hitFlash ? '#FFFFFF' : baseColor;

  // Pulsing neon outline glow so [WORD] enemies pop immediately
  if (inv.wordObj) {
    const pulse = 0.4 + 0.35 * Math.sin(time * 6);
    ctx.save();
    ctx.strokeStyle = inv.wordObj.color;
    ctx.globalAlpha = pulse;
    ctx.lineWidth = Math.max(1, 1.6 * scale);
    ctx.shadowColor = inv.wordObj.color;
    ctx.shadowBlur = 8 * scale;
    ctx.beginPath();
    ctx.roundRect(
      bx - 5 * scale,
      by - 5 * scale,
      cols * vSize + 10 * scale,
      rows * vSize + 10 * scale,
      6 * scale
    );
    ctx.stroke();
    ctx.restore();
  }

  // Voxel body — word enemies get a per-block neon shadow glow
  ctx.save();
  if (inv.wordObj) {
    ctx.shadowColor = inv.wordObj.color;
    ctx.shadowBlur = (5 + 3 * Math.sin(time * 6)) * scale;
  }
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      if (mat[r][col] === '1') {
        drawVoxelBlock(ctx, bx + col * vSize, by + r * vSize, vSize - 0.5, vSize - 0.5, depth, cellColor);
      }
    }
  }
  ctx.restore();

  // White hit-flash overlay pass (on top of the body, under cryo shell)
  if (hitFlash && !cryo) {
    ctx.save();
    ctx.globalAlpha = Math.min(0.55, (inv.hitT ?? 0) * 6);
    ctx.fillStyle = '#FFFFFF';
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        if (mat[r][col] === '1') {
          ctx.fillRect(bx + col * vSize, by + r * vSize, vSize - 0.5, vSize - 0.5);
        }
      }
    }
    ctx.restore();
  }

  // Crystalline ice-shell overlay + frost glints while cryo-frozen
  if (cryo) {
    ctx.save();
    const pad = 6 * scale;
    const shellPulse = 0.7 + 0.3 * Math.sin(time * 5);
    ctx.fillStyle = `rgba(186,230,253,${0.16 * shellPulse})`;
    ctx.strokeStyle = '#BAE6FD';
    ctx.lineWidth = Math.max(1, 1.8 * scale);
    ctx.shadowColor = '#7DD3FC';
    ctx.shadowBlur = 10 * scale;
    ctx.beginPath();
    ctx.roundRect(bx - pad, by - pad, cols * vSize + pad * 2, rows * vSize + pad * 2, 8 * scale);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;

    // Frost glints — deterministic sparkle cross positions
    for (let k = 0; k < 6; k++) {
      const gx = bx + (((k * 37 + 11) % 100) / 100) * cols * vSize;
      const gy = by + (((k * 53 + 7) % 100) / 100) * rows * vSize;
      const tw = 0.5 + 0.5 * Math.sin(time * 9 + k * 2.1);
      ctx.globalAlpha = 0.3 + tw * 0.6;
      ctx.strokeStyle = '#E0F2FE';
      ctx.lineWidth = Math.max(0.8, 1.1 * scale);
      const gs = (1.8 + tw * 2.2) * scale;
      ctx.beginPath();
      ctx.moveTo(gx - gs, gy);
      ctx.lineTo(gx + gs, gy);
      ctx.moveTo(gx, gy - gs);
      ctx.lineTo(gx, gy + gs);
      ctx.stroke();
    }
    ctx.restore();
  }

  if (inDanger) {
    ctx.fillStyle = '#EF4444';
    ctx.font = `800 ${Math.max(9, Math.round(11 * scale))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.fillText('▲', inv.x, by - 5);
  }

  if (inv.wordObj) {
    const label = `[${wordLabel(inv.wordObj, activeLang)}]`;
    const fontSize = Math.max(9, Math.round(11 * scale));
    ctx.font = `800 ${fontSize}px "JetBrains Mono", monospace`;
    const tw = ctx.measureText(label).width;
    const pw = tw + 10;
    const ph = fontSize + 6;
    const px = inv.x - pw / 2;
    const py = by - ph - 4;

    ctx.fillStyle = theme === 'obsidian' ? 'rgba(9,10,15,0.88)' : 'rgba(255,255,255,0.92)';
    ctx.strokeStyle = inv.wordObj.color;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(px, py, pw, ph, 4);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = inv.wordObj.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, inv.x, py + ph / 2 + 0.5);
  }
}

// ---------------------------------------------------------------------------
// Active boss renderer (Sol / Opus 5.5 / SubQ)
// ---------------------------------------------------------------------------

export interface ActiveBossOpts {
  width: number;
  height: number;
  scale: number;
  time: number;
  theme: Theme;
  activeLang: Lang;
  playerX: number;
  playerY: number;
  bossElapsedSec?: number;
  bossMaxSec?: number;
  phaseLabel?: string;
}

export function drawActiveBoss(
  ctx: CanvasRenderingContext2D,
  boss: ActiveBoss,
  opts: ActiveBossOpts
): void {
  const pal = getPalette(opts.theme);
  const s = opts.scale;
  const { width, height, time } = opts;
  const bx = boss.x ?? width / 2;
  const by = boss.y ?? height * 0.28;
  const dying = boss.phase === 'dying';
  const whiteFlash = dying && Math.sin(time * 14) > 0;
  const shakeX = dying ? (Math.random() - 0.5) * 10 * s : 0;
  const shakeY = dying ? (Math.random() - 0.5) * 10 * s : 0;
  const ex = bx + shakeX;
  const ey = by + shakeY;
  const exhausted = boss.phase === 'exhausted';
  const cfg = boss.config;
  const bossName = cfg?.name ?? boss.id.toUpperCase();
  const bossSubtitle = cfg?.subtitle ?? '';
  const bossColor = cfg?.color ?? '#00E5FF';
  const beamColor = cfg?.beamColor ?? '#FF2E93';

  ctx.save();

  // Boss music / phase accent glow — pulsing aura tinted by boss color,
  // shifts to attack beam color while telegraphing, emerald when exhausted.
  if (!dying) {
    const attacking = isAttackPhase(boss);
    const auraCol = exhausted ? pal.emerald : attacking ? beamColor : bossColor;
    const auraPulse = 0.5 + 0.5 * Math.sin(time * (attacking ? 9 : 3.2));
    const auraR = (attacking ? 120 : 100) * s;
    const grad = ctx.createRadialGradient(ex, ey, 0, ex, ey, auraR);
    grad.addColorStop(0, hexToRgba(auraCol, 0.10 + auraPulse * 0.07));
    grad.addColorStop(0.55, hexToRgba(auraCol, 0.05 + auraPulse * 0.03));
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(ex, ey, auraR, 0, Math.PI * 2);
    ctx.fill();

    // Thin accent ring marking the boss's combat phase
    ctx.strokeStyle = hexToRgba(auraCol, 0.22 + auraPulse * 0.15);
    ctx.lineWidth = Math.max(1, 1.4 * s);
    ctx.beginPath();
    ctx.arc(ex, ey, auraR * 0.72, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 1. GPT 6.2 SOL
  if (boss.id === 'sol') {
    const r = 34 * s;
    if (!exhausted && !dying) {
      for (let i = 0; i < 12; i++) {
        const ang = time * 1.1 + (i * Math.PI * 2) / 12;
        const fx = ex + Math.cos(ang) * (r + 12 * s);
        const fy = ey + Math.sin(ang) * (r + 12 * s);
        drawVoxelBlock(ctx, fx - 5 * s, fy - 5 * s, 10 * s, 10 * s, 4 * s, i % 2 === 0 ? '#FFB800' : '#EF4444');
      }
    }
    const outerCol = whiteFlash ? '#FFFFFF' : exhausted ? '#A89F91' : '#EF4444';
    const midCol = whiteFlash ? '#FFFFFF' : exhausted ? '#C5B9A5' : '#FF6B1A';
    const innerCol = whiteFlash ? '#FFFFFF' : exhausted ? '#DFD6C7' : '#FFB800';
    drawVoxelBlock(ctx, ex - r, ey - r * 0.72, r * 2, r * 1.44, 8 * s, outerCol);
    drawVoxelBlock(ctx, ex - r * 0.74, ey - r * 0.92, r * 1.48, r * 1.84, 8 * s, midCol);
    drawVoxelBlock(ctx, ex - r * 0.48, ey - r * 0.48, r * 0.96, r * 0.96, 6 * s, innerCol);
  }

  // 2. OPUS 5.5
  else if (boss.id === 'opus') {
    const headW = 62 * s;
    const headH = 44 * s;
    const bodyCol = whiteFlash ? '#FFFFFF' : exhausted ? '#D97742' : '#FF6B1A';
    const tentCol = whiteFlash ? '#FFFFFF' : exhausted ? '#B45D30' : '#EA580C';

    for (let i = 0; i < 6; i++) {
      const txBase = ex - 44 * s + i * 17.6 * s;
      for (let seg = 0; seg < 4; seg++) {
        const wave = exhausted || dying
          ? Math.sin(time * 1.5 + i) * 2 * s
          : Math.sin(time * 6 + i * 1.1 + seg * 0.8) * 6 * s;
        const ty = ey + 18 * s + seg * 9 * s;
        drawVoxelBlock(ctx, txBase + wave - 4 * s, ty, 8 * s, 7 * s, 3 * s, tentCol);
      }
    }
    drawVoxelBlock(ctx, ex - headW / 2, ey - headH / 2, headW, headH, 8 * s, bodyCol);
    drawVoxelBlock(ctx, ex - headW * 0.36, ey - headH * 0.65, headW * 0.72, headH * 0.35, 6 * s, bodyCol);

    if (!whiteFlash) {
      ctx.fillStyle = '#090A0F';
      ctx.font = `800 ${Math.round(16 * s)}px "JetBrains Mono", monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if (exhausted || dying) {
        ctx.fillText(dying ? 'X_X' : '>~<', ex, ey + 2 * s);
      } else {
        drawVoxelBlock(ctx, ex - 16 * s, ey - 4 * s, 10 * s, 8 * s, 2 * s, '#FFF7ED');
        drawVoxelBlock(ctx, ex + 6 * s, ey - 4 * s, 10 * s, 8 * s, 2 * s, '#FFF7ED');
        ctx.fillStyle = '#EF4444';
        ctx.fillRect(ex - 12 * s, ey - 2 * s, 4 * s, 4 * s);
        ctx.fillRect(ex + 10 * s, ey - 2 * s, 4 * s, 4 * s);
      }
    }
  }

  // 3. SUBQ
  else if (boss.id === 'subq') {
    const bw = 72 * s;
    const bh = 52 * s;
    const flicker = exhausted && Math.floor(time * 18) % 3 === 0;
    const c1 = whiteFlash ? '#FFFFFF' : exhausted ? (flicker ? '#D4D4D8' : '#71717A') : '#00E5FF';
    const c2 = whiteFlash ? '#FFFFFF' : exhausted ? (flicker ? '#A1A1AA' : '#52525B') : '#7C5CFF';
    const c3 = whiteFlash ? '#FFFFFF' : exhausted ? '#F4F4F5' : '#FF2E93';
    const c4 = whiteFlash ? '#FFFFFF' : exhausted ? '#3F3F46' : '#FFB800';

    for (let i = 0; i < 6; i++) {
      const ang = time * (exhausted ? 0.35 : 1.8) + (i * Math.PI * 2) / 6;
      const ox = ex + Math.cos(ang) * 58 * s;
      const oy = ey + Math.sin(ang) * 34 * s;
      drawVoxelBlock(ctx, ox - 5 * s, oy - 5 * s, 10 * s, 10 * s, 4 * s, i % 2 === 0 ? c1 : c3);
    }
    drawVoxelBlock(ctx, ex - bw / 2, ey - bh / 2, bw, bh, 9 * s, c2);
    drawVoxelBlock(ctx, ex - bw * 0.32, ey - bh * 0.32, bw * 0.64, bh * 0.64, 7 * s, c1);
    drawVoxelBlock(ctx, ex + 6 * s, ey + 6 * s, 22 * s, 20 * s, 7 * s, c3);
    drawVoxelBlock(ctx, ex - 10 * s, ey - 10 * s, 20 * s, 20 * s, 5 * s, c4);
  }

  // Intro warning banner
  if (boss.phase === 'intro') {
    const pulse = 0.55 + Math.sin(time * 14) * 0.45;
    ctx.save();
    ctx.globalAlpha = pulse;
    ctx.fillStyle = pal.crimson;
    ctx.font = `800 ${Math.max(13, Math.round(18 * s))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(`⚠ WARNING // ${bossName} APPROACHING ⚠`, width / 2, height * 0.56);
    ctx.fillStyle = pal.muted;
    ctx.font = `700 ${Math.max(10, Math.round(12 * s))}px "JetBrains Mono", monospace`;
    ctx.fillText(bossSubtitle, width / 2, height * 0.56 + 22 * s);
    ctx.restore();
    ctx.restore();
    return;
  }

  // BOSS CLOCK mm:ss / 02:00 + enrage/overdrive pill (top-center HUD)
  if (!dying) {
    const elapsed = opts.bossElapsedSec ?? boss.elapsed ?? 0;
    const maxSec = opts.bossMaxSec ?? 120;
    const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
    const ss = String(Math.floor(elapsed % 60)).padStart(2, '0');
    const maxLabel = `${String(Math.floor(maxSec / 60)).padStart(2, '0')}:${String(Math.floor(maxSec % 60)).padStart(2, '0')}`;
    const clockY = Math.max(22, 24 * s);
    const clockTxt = `BOSS CLOCK ${mm}:${ss} / ${maxLabel}`;
    const fs = Math.max(10, Math.round(12 * s));
    ctx.font = `800 ${fs}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    const clockW = ctx.measureText(clockTxt).width + 22;
    ctx.fillStyle = opts.theme === 'obsidian' ? 'rgba(9,10,15,0.85)' : 'rgba(255,255,255,0.9)';
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(width / 2 - clockW / 2, clockY - fs - 5, clockW, fs + 12, 5);
    ctx.fill();
    ctx.stroke();
    const warn = elapsed >= maxSec - 8;
    ctx.fillStyle = warn ? pal.crimson : pal.text;
    ctx.fillText(clockTxt, width / 2, clockY);

    // Enrage / overdrive pill from strict <=120s pacing
    const pacing = getBossPacingState(elapsed);
    if (elapsed >= 60) {
      const label = opts.phaseLabel && opts.phaseLabel !== 'SOLAR FLARE'
        ? opts.phaseLabel
        : pacing.phaseLabel;
      const pillCol = pacing.damageMultiplier >= 4
        ? pal.crimson
        : pacing.damageMultiplier >= 2.5
          ? pal.orange
          : pal.gold;
      const pfs = Math.max(9, Math.round(10 * s));
      ctx.font = `800 ${pfs}px "JetBrains Mono", monospace`;
      const pw = ctx.measureText(label).width + 18;
      const py = clockY + 12;
      ctx.fillStyle = pillCol;
      ctx.beginPath();
      ctx.roundRect(width / 2 - pw / 2, py, pw, pfs + 8, 4);
      ctx.fill();
      ctx.fillStyle = '#090A0F';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, width / 2, py + (pfs + 8) / 2 + 0.5);
      ctx.textBaseline = 'alphabetic';
    }
  }

  // Boss name & HP bar
  if (!dying) {
    const barW = Math.min(width * 0.68, 280 * s);
    const barX = ex - barW / 2;
    const barY = ey - 54 * s;
    const hpPct = Math.max(0, boss.hp / boss.maxHp);

    ctx.fillStyle = pal.text;
    ctx.font = `800 ${Math.max(10, Math.round(11.5 * s))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(`${bossName}  //  ${Math.ceil(boss.hp)} HP`, ex, barY - 7);

    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(barX, barY, barW, 7);
    ctx.fillStyle = exhausted ? pal.emerald : bossColor;
    ctx.fillRect(barX, barY, barW * hpPct, 7);
  }

  // Telegraph / armed / exhausted banner
  const bannerY = ey + 56 * s;
  const pacing = getBossPacingState(opts.bossElapsedSec ?? boss.elapsed ?? 0);
  const forceExhausted = exhausted || pacing.forceExhausted;
  if (isAttackPhase(boss) && boss.requiredPrompt) {
    const attackDur = boss.attackDuration ?? 3;
    const pct = attackDur > 0 ? Math.max(0, Math.min(1, (boss.attackTimer ?? 0) / attackDur)) : 0.5;
    const group = DEFENSE_GROUPS[boss.requiredAction];
    const isArmed = !!boss.armedDefense;
    const promptText = isArmed
      ? opts.activeLang === 'ru'
        ? `✓ ГОТОВО: ${boss.requiredPrompt}`
        : `✓ ARMED: ${boss.requiredPrompt}`
      : boss.requiredPrompt;
    const pillCol = isArmed ? pal.emerald : group?.color ?? pal.cyan;

    // Charge laser sightline toward player
    ctx.strokeStyle = beamColor;
    ctx.globalAlpha = 0.25 + (1 - pct) * 0.65;
    ctx.lineWidth = (1.5 + (1 - pct) * 6) * s;
    ctx.beginPath();
    ctx.moveTo(ex, ey + 26 * s);
    ctx.lineTo(opts.playerX, opts.playerY);
    ctx.stroke();
    ctx.globalAlpha = 1;

    const fs = Math.max(12, Math.round(16 * s));
    ctx.font = `800 ${fs}px "JetBrains Mono", monospace`;
    const tw = ctx.measureText(promptText).width + 26;
    const ph = fs + 18;
    ctx.fillStyle = opts.theme === 'obsidian' ? 'rgba(9,10,15,0.92)' : 'rgba(255,255,255,0.95)';
    ctx.strokeStyle = pillCol;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.roundRect(ex - tw / 2, bannerY - ph / 2, tw, ph, 7);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = pillCol;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(promptText, ex, bannerY - 3);

    const cw = tw - 16;
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    ctx.fillRect(ex - cw / 2, bannerY + fs * 0.42, cw, 4);
    ctx.fillStyle = !isArmed && pct < 0.3 ? pal.crimson : pillCol;
    ctx.fillRect(ex - cw / 2, bannerY + fs * 0.42, cw * pct, 4);
  } else if (forceExhausted) {
    const exhaustDur = boss.exhaustDuration ?? 8;
    const pct = exhaustDur > 0
      ? Math.max(0, Math.min(1, (boss.exhaustTimer ?? exhaustDur) / exhaustDur))
      : 0;
    const lbl = opts.activeLang === 'ru' ? 'ВЫДОХСЯ // СТРЕЛЯЙ ЛЮБЫМИ СЛОВАМИ!' : 'EXHAUSTED // FIRE FREE!';
    const fs = Math.max(10, Math.round(12 * s));
    ctx.font = `800 ${fs}px "JetBrains Mono", monospace`;
    const tw = ctx.measureText(lbl).width + 22;
    ctx.fillStyle = 'rgba(16,185,129,0.16)';
    ctx.strokeStyle = pal.emerald;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(ex - tw / 2, bannerY - 14, tw, 28, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = pal.emerald;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(lbl, ex, bannerY - 2);
    ctx.fillRect(ex - (tw - 14) / 2, bannerY + 9, (tw - 14) * pct, 3);
  }

  ctx.restore();
}

// ---------------------------------------------------------------------------
// Warp outro HUD
// ---------------------------------------------------------------------------

export interface WarpOutroOpts {
  width: number;
  height: number;
  scale: number;
  theme: Theme;
}

const SUBQ_SHOT_COLORS = ['#00E5FF', '#7C5CFF', '#FF2E93', '#FFB800'];

export function drawWarpOutroHUD(
  ctx: CanvasRenderingContext2D,
  o: OutroState,
  opts: WarpOutroOpts
): void {
  const pal = getPalette(opts.theme);
  const s = opts.scale;
  const W = opts.width;
  const H = opts.height;
  const t = o.t;
  const p = Math.max(0, Math.min(1, (t - 0.55) / 2.9));
  const currentTokens = o.currentTokens ?? 128_000;
  const boomFired = !!o.boomFired;
  const milestoneFlashTimer = o.milestoneFlashTimer ?? 0;
  const milestoneLabel = o.milestoneLabel ?? '';
  const milestoneColor = o.milestoneColor ?? '#00E5FF';

  // Radial speed lines around viewport edges
  if (p > 0.05 && t < 4.15) {
    ctx.save();
    const lineCount = Math.floor(14 + p * 34);
    const cx = W / 2;
    const cy = H * 0.45;
    for (let i = 0; i < lineCount; i++) {
      const ang = (i / lineCount) * Math.PI * 2 + t * 0.4;
      const innerR = Math.min(W, H) * (0.48 - p * 0.16);
      const outerR = Math.max(W, H) * 0.85;
      ctx.strokeStyle = SUBQ_SHOT_COLORS[i % SUBQ_SHOT_COLORS.length];
      ctx.globalAlpha = (0.12 + p * 0.45) * (0.6 + Math.sin(t * 25 + i) * 0.4);
      ctx.lineWidth = 1.2 + p * 2.2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * innerR, cy + Math.sin(ang) * innerR);
      ctx.lineTo(cx + Math.cos(ang) * outerR, cy + Math.sin(ang) * outerR);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Subtle RGB chromatic pulse at peak thrust
  if (p > 0.68 && t < 3.95) {
    const inten = (p - 0.68) / 0.32;
    ctx.save();
    ctx.strokeStyle = `rgba(0,229,255,${inten * 0.35})`;
    ctx.lineWidth = 6;
    ctx.strokeRect(3, 3, W - 6, H - 6);
    ctx.strokeStyle = `rgba(255,46,147,${inten * 0.35})`;
    ctx.lineWidth = 4;
    ctx.strokeRect(7, 7, W - 14, H - 14);
    ctx.restore();
  }

  // Architectural holographic context velocity gauge
  if (t >= 0.4 && t < 4.1) {
    const fadeIn = Math.min(1, (t - 0.4) / 0.3);
    const fadeOut = t > 3.75 ? Math.max(0, 1 - (t - 3.75) / 0.35) : 1;
    ctx.save();
    ctx.globalAlpha = fadeIn * fadeOut;

    const gx = W / 2;
    const gy = Math.max(76, H * 0.31);
    const barW = Math.min(W * 0.74, 340 * s);

    ctx.fillStyle = pal.muted;
    ctx.font = `700 ${Math.max(9, Math.round(11 * s))}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'center';
    ctx.fillText('WARP CONTEXT ACCELERATION', gx, gy - 36 * s);

    const bigText = `${formatWarpCounter(currentTokens)} TOKENS`;
    ctx.font = `800 ${Math.max(22, Math.round(36 * s))}px "JetBrains Mono", monospace`;
    ctx.fillStyle = boomFired ? '#FF2E93' : pal.text;
    ctx.shadowColor = boomFired ? '#FF2E93' : '#00E5FF';
    ctx.shadowBlur = 14 + p * 18;
    ctx.fillText(bigText, gx, gy);
    ctx.shadowBlur = 0;

    const bx = gx - barW / 2;
    const by = gy + 14 * s;
    ctx.fillStyle = 'rgba(255,255,255,0.12)';
    ctx.fillRect(bx, by, barW, 8 * s);
    const grad = ctx.createLinearGradient(bx, 0, bx + barW, 0);
    grad.addColorStop(0, '#00E5FF');
    grad.addColorStop(0.45, '#7C5CFF');
    grad.addColorStop(0.8, '#FF2E93');
    grad.addColorStop(1, '#FFB800');
    ctx.fillStyle = grad;
    ctx.fillRect(bx, by, barW * (boomFired ? 1 : p), 8 * s);

    if (milestoneFlashTimer > 0) {
      ctx.fillStyle = milestoneColor;
      ctx.font = `800 ${Math.max(11, Math.round(14 * s))}px "JetBrains Mono", monospace`;
      ctx.fillText(`// ${milestoneLabel} //`, gx, by + 26 * s);
    }
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// Rich arcade FX helpers (called by engine.ts for word/beam/boss effects)
// ---------------------------------------------------------------------------

/** Jagged polyline through `points`, subdividing each segment with
 *  perpendicular jitter so bolts look electric rather than straight. */
function jaggedPath(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number }[],
  amp: number,
  subdivisions: number
): void {
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 0; i < points.length - 1; i++) {
    const p1 = points[i];
    const p2 = points[i + 1];
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    for (let k = 1; k <= subdivisions; k++) {
      const f = k / subdivisions;
      const jitter =
        k === subdivisions ? 0 : (Math.random() * 2 - 1) * amp * (1 - Math.abs(f - 0.5) * 2);
      ctx.lineTo(p1.x + dx * f + nx * jitter, p1.y + dy * f + ny * jitter);
    }
  }
}

/**
 * Multi-segment jagged lightning arc: thick outer glow + bright core,
 * plus 2-3 thinner fork branches and electric impact sparks.
 */
export function drawFractalLightning(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number }[],
  color: string,
  alpha = 1,
  scale = 1
): void {
  if (!points || points.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawPass = (w: number, col: string, a: number, blur: number) => {
    ctx.strokeStyle = col;
    ctx.globalAlpha = a;
    ctx.lineWidth = w;
    ctx.shadowColor = color;
    ctx.shadowBlur = blur;
    jaggedPath(ctx, points, 7 * scale, 4);
    ctx.stroke();
  };

  // Outer glow -> mid arc -> white-hot core
  drawPass(7 * scale, color, alpha * 0.3, 14 * scale);
  drawPass(3.4 * scale, color, alpha * 0.85, 8 * scale);
  drawPass(1.3 * scale, '#FFFFFF', alpha, 4 * scale);
  ctx.shadowBlur = 0;

  // Fork branches from mid-arc points
  const forkCount = Math.min(3, points.length - 2);
  for (let f = 0; f < forkCount; f++) {
    const idx = 1 + Math.floor(Math.random() * (points.length - 2));
    const p = points[idx];
    const dir = Math.random() > 0.5 ? 1 : -1;
    const len = (14 + Math.random() * 22) * scale;
    const ang = dir * (0.5 + Math.random() * 0.9);
    const tip = {
      x: p.x + Math.cos(ang) * len,
      y: p.y + Math.sin(ang) * len
    };
    ctx.strokeStyle = color;
    ctx.globalAlpha = alpha * 0.55;
    ctx.lineWidth = 1.1 * scale;
    jaggedPath(ctx, [p, tip], 4 * scale, 3);
    ctx.stroke();
  }
  ctx.globalAlpha = alpha;

  // Impact sparks at the arc head
  const head = points[points.length - 1];
  for (let i = 0; i < 6; i++) {
    const ang = Math.random() * Math.PI * 2;
    const len = (3 + Math.random() * 9) * scale;
    ctx.strokeStyle = i % 2 === 0 ? '#FFFFFF' : color;
    ctx.globalAlpha = alpha * (0.5 + Math.random() * 0.5);
    ctx.lineWidth = Math.max(0.8, 1.2 * scale);
    ctx.beginPath();
    ctx.moveTo(head.x, head.y);
    ctx.lineTo(head.x + Math.cos(ang) * len, head.y + Math.sin(ang) * len);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Explosion: glowing inner fireball flash + primary shockwave ring +
 * secondary chromatic halo ring. `r` is the current radius, `maxR` the cap.
 */
export function drawExplosionRing(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  maxR: number,
  color: string,
  alpha = 1,
  scale = 1
): void {
  if (r <= 0 || maxR <= 0) return;
  const prog = Math.min(1, r / maxR);
  const inv = 1 - prog;
  ctx.save();

  // Inner fireball flash — brightest early, collapses fast
  const fireR = Math.max(1, r * (0.55 + inv * 0.45));
  const fireA = alpha * Math.min(1, inv * 2.2);
  const grad = ctx.createRadialGradient(x, y, 0, x, y, fireR);
  grad.addColorStop(0, '#FFFFFF');
  grad.addColorStop(0.35, hexToRgba(color, 0.9 * fireA));
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalAlpha = Math.min(1, fireA + 0.25);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(x, y, fireR, 0, Math.PI * 2);
  ctx.fill();

  // Primary shockwave ring
  ctx.globalAlpha = alpha * inv;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, (5 * inv + 0.8) * scale);
  ctx.shadowColor = color;
  ctx.shadowBlur = 16 * scale * inv;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.stroke();

  // Secondary chromatic halo ring (magenta offset)
  ctx.globalAlpha = alpha * inv * 0.6;
  ctx.strokeStyle = '#FF2E93';
  ctx.lineWidth = Math.max(0.8, 2.2 * scale * inv);
  ctx.shadowColor = '#FF2E93';
  ctx.shadowBlur = 10 * scale * inv;
  ctx.beginPath();
  ctx.arc(x, y, r * 1.14, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

/**
 * Triple-layer laser beam: wide translucent glow + saturated outer beam
 * + blazing white inner core, with perpendicular flare sparks.
 */
export function drawHyperBeam(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  color: string,
  alpha = 1,
  scale = 1
): void {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  if (len < 1) return;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;

  ctx.save();
  ctx.lineCap = 'round';

  const layer = (w: number, col: string, a: number, blur: number) => {
    ctx.strokeStyle = col;
    ctx.globalAlpha = a;
    ctx.lineWidth = w;
    ctx.shadowColor = color;
    ctx.shadowBlur = blur;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };

  layer(width * 3.2 * scale, color, alpha * 0.14, 18 * scale);
  layer(width * 1.4 * scale, color, alpha * 0.55, 10 * scale);
  layer(width * scale, color, alpha * 0.95, 0);
  layer(width * 0.38 * scale, '#FFFFFF', alpha, 6 * scale);
  ctx.shadowBlur = 0;

  // Perpendicular flare sparks along the beam
  const sparkCount = Math.max(3, Math.floor(len / (46 * scale)));
  for (let i = 0; i < sparkCount; i++) {
    const f = (i + 0.5) / sparkCount;
    const bx = x1 + dx * f;
    const by = y1 + dy * f;
    const side = i % 2 === 0 ? 1 : -1;
    const sl = (4 + Math.random() * 8) * scale * (width / 4 + 0.5);
    ctx.strokeStyle = i % 3 === 0 ? '#FFFFFF' : color;
    ctx.globalAlpha = alpha * 0.7;
    ctx.lineWidth = Math.max(0.8, 1.1 * scale);
    ctx.beginPath();
    ctx.moveTo(bx - px * sl * 0.4, by - py * sl * 0.4);
    ctx.lineTo(bx + px * sl * side, by + py * sl * side);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Gravity vortex: spinning dark singularity core + 4 logarithmic spiral
 * accretion arms + bright event-horizon ring. `angle` spins over time.
 */
export function drawVortexSwirl(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  angle: number,
  color: string,
  alpha = 1,
  scale = 1
): void {
  if (radius <= 0) return;
  ctx.save();

  // Accretion glow disc
  const disc = ctx.createRadialGradient(x, y, 0, x, y, radius);
  disc.addColorStop(0, 'rgba(10,6,24,0.9)');
  disc.addColorStop(0.55, hexToRgba(color, 0.28 * alpha));
  disc.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = disc;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fill();

  // 4 logarithmic spiral accretion arms
  ctx.lineCap = 'round';
  for (let arm = 0; arm < 4; arm++) {
    const armOffset = (arm * Math.PI) / 2;
    ctx.strokeStyle = arm % 2 === 0 ? color : '#FFB800';
    ctx.globalAlpha = alpha * (arm % 2 === 0 ? 0.75 : 0.5);
    ctx.lineWidth = Math.max(1, 2.2 * scale);
    ctx.shadowColor = color;
    ctx.shadowBlur = 8 * scale;
    ctx.beginPath();
    const steps = 26;
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const rad = radius * (0.18 + 0.82 * f);
      const a = angle + armOffset + f * 2.6; // logarithmic-ish spiral
      const px = x + Math.cos(a) * rad;
      const py = y + Math.sin(a) * rad * 0.92;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.shadowBlur = 0;

  // Dark singularity core
  ctx.fillStyle = 'rgba(4,2,12,0.95)';
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.22, 0, Math.PI * 2);
  ctx.fill();

  // Event horizon ring — purple inner, gold outer
  ctx.strokeStyle = hexToRgba(color, 0.9 * alpha);
  ctx.lineWidth = Math.max(1, 2.4 * scale);
  ctx.shadowColor = color;
  ctx.shadowBlur = 12 * scale;
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.24, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = hexToRgba('#FFB800', 0.7 * alpha);
  ctx.lineWidth = Math.max(0.8, 1.2 * scale);
  ctx.beginPath();
  ctx.arc(x, y, radius * 0.3, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}

/**
 * Full-viewport cryo overlay: icy blue vignette along the edges plus
 * drifting frost crystals while the formation is frozen.
 */
export function drawCryoFieldOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cryoTimer: number,
  time: number
): void {
  if (cryoTimer <= 0) return;
  const strength = Math.min(1, cryoTimer / 2.5);
  ctx.save();

  // Edge vignette — icy blue creeping in from the borders
  const cx = width / 2;
  const cy = height / 2;
  const grad = ctx.createRadialGradient(cx, cy, Math.min(width, height) * 0.32, cx, cy, Math.max(width, height) * 0.75);
  grad.addColorStop(0, 'rgba(125,211,252,0)');
  grad.addColorStop(1, `rgba(125,211,252,${0.28 * strength})`);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Secondary linear frost bands on left/right edges
  const band = ctx.createLinearGradient(0, 0, width * 0.12, 0);
  band.addColorStop(0, `rgba(186,230,253,${0.16 * strength})`);
  band.addColorStop(1, 'rgba(186,230,253,0)');
  ctx.fillStyle = band;
  ctx.fillRect(0, 0, width * 0.12, height);
  const band2 = ctx.createLinearGradient(width, 0, width * 0.88, 0);
  band2.addColorStop(0, `rgba(186,230,253,${0.16 * strength})`);
  band2.addColorStop(1, 'rgba(186,230,253,0)');
  ctx.fillStyle = band2;
  ctx.fillRect(width * 0.88, 0, width * 0.12, height);

  // Drifting frost crystals
  const count = 42;
  for (let i = 0; i < count; i++) {
    const hx = ((i * 73 + 19) % 100) / 100;
    const hy = ((i * 41 + 7) % 100) / 100;
    const drift = (time * (6 + (i % 5) * 3) + i * 37) % (height + 40);
    const fy = (hy * height * 0.6 + drift) % (height + 40) - 20;
    const fx = hx * width + Math.sin(time * 0.8 + i) * 14;
    const tw = 0.5 + 0.5 * Math.sin(time * 3 + i * 1.7);
    const edgeBias = Math.min(fx, width - fx) / (width * 0.5); // brighter near edges
    ctx.globalAlpha = (0.12 + tw * 0.3) * strength * (0.5 + (1 - edgeBias) * 0.8);
    ctx.fillStyle = '#E0F2FE';
    const sz = 1 + (i % 3);
    ctx.fillRect(fx - sz / 2, fy - sz / 2, sz, sz);
  }
  ctx.restore();
}

/** Crisp star-shaped neon muzzle flash at ship pylons. */
export function drawMuzzleFlash(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  color: string,
  radius: number,
  alpha = 1
): void {
  if (radius <= 0 || alpha <= 0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(x, y);

  // Glow halo
  ctx.fillStyle = hexToRgba(color, 0.3);
  ctx.beginPath();
  ctx.arc(0, 0, radius * 1.6, 0, Math.PI * 2);
  ctx.fill();

  // 8-point star
  ctx.fillStyle = color;
  ctx.shadowColor = color;
  ctx.shadowBlur = radius * 1.2;
  ctx.beginPath();
  const spikes = 8;
  for (let i = 0; i < spikes * 2; i++) {
    const ang = (Math.PI / spikes) * i - Math.PI / 2;
    const rr = i % 2 === 0 ? radius : radius * 0.38;
    const px = Math.cos(ang) * rr;
    const py = Math.sin(ang) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();

  // White-hot core
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.32, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Glowing duplicated-word token chip streaming from a multi-kill
 * toward the top context HUD.
 */
export function drawMultiKillTokenChip(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  label: string,
  color: string,
  alpha = 1,
  scale = 1
): void {
  if (alpha <= 0) return;
  ctx.save();
  ctx.font = `800 ${Math.round(11 * scale)}px "JetBrains Mono", monospace`;
  const tw = ctx.measureText(label).width;
  const padX = 9 * scale;
  const h = 20 * scale;
  const w = tw + padX * 2;

  ctx.globalAlpha = alpha;
  ctx.shadowColor = color;
  ctx.shadowBlur = 10 * scale;
  ctx.fillStyle = 'rgba(9,10,15,0.85)';
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, 1.4 * scale);
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, 5 * scale);
  ctx.fill();
  ctx.stroke();
  ctx.shadowBlur = 0;

  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, x, y + 0.5 * scale);
  ctx.restore();
}

/**
 * Tapered glowing Bezier plasma bolt with a bright white leading tip
 * and a chromatic ribbon trail. `trail` is ordered oldest -> newest;
 * the LAST point is the head.
 */
export function drawBoltWithGlow(
  ctx: CanvasRenderingContext2D,
  trail: { x: number; y: number }[],
  color: string,
  piercing = false,
  scale = 1
): void {
  if (!trail || trail.length < 2) return;
  const head = trail[trail.length - 1];
  const tail = trail[0];
  const baseW = (piercing ? 3.4 : 2.4) * scale;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const strokeTrail = (widthFn: (f: number) => number, col: string, a: number, blur: number) => {
    ctx.strokeStyle = col;
    ctx.globalAlpha = a;
    ctx.shadowColor = color;
    ctx.shadowBlur = blur;
    // Draw as segmented strokes so width can taper toward the tail
    for (let i = trail.length - 1; i > 0; i--) {
      const f = i / (trail.length - 1); // 1 = head
      ctx.lineWidth = Math.max(0.4, widthFn(f));
      ctx.beginPath();
      ctx.moveTo(trail[i - 1].x, trail[i - 1].y);
      ctx.lineTo(trail[i].x, trail[i].y);
      ctx.stroke();
    }
  };

  // Chromatic ribbon trail — magenta fringe
  strokeTrail((f) => baseW * 2.6 * f + 0.3, 'rgba(255,46,147,0.35)', 1, 10 * scale);
  // Saturated outer beam
  strokeTrail((f) => baseW * 1.5 * f + 0.3, color, 0.9, 6 * scale);
  // Bright inner core
  strokeTrail((f) => baseW * 0.6 * f + 0.2, '#FFFFFF', 1, 0);
  ctx.shadowBlur = 0;

  // Blazing white leading tip
  ctx.fillStyle = '#FFFFFF';
  ctx.shadowColor = '#FFFFFF';
  ctx.shadowBlur = 12 * scale;
  ctx.beginPath();
  ctx.arc(head.x, head.y, Math.max(1.6, baseW * 0.9), 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;

  // Subtle tail ember
  ctx.fillStyle = hexToRgba(color, 0.5);
  ctx.beginPath();
  ctx.arc(tail.x, tail.y, Math.max(0.8, baseW * 0.4), 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

// ---------------------------------------------------------------------------
// 1200x675 PNG Flight Recorder Certificate
// ---------------------------------------------------------------------------

export interface CertificateParams {
  isCrash: boolean;
  theme: Theme;
  isTouchDevice: boolean;
  activeLang: Lang;
  gameMode: GameMode;
  nickname: string;
  callsign: string;
  runTime: number;
  peakRankCode: string;
  tokens: number;
  realTokens: number;
  shipStage: ShipStage | number;
  bossesDefeated: BossId[] | null;
  typedWords: string[];
  savantVerdict: SavantVerdict | null;
  /** Optional Stage-A2 harness stats shown on the certificate. */
  harnessWaves?: number;
  duplicatedWords?: number;
}

export interface CertificateResult {
  dataUrl: string;
  xPostText: string;
  width: 1200;
  height: 675;
}

function mmss(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function generateCertificatePNG(params: CertificateParams): CertificateResult {
  const W = 1200;
  const H = 675;
  const off = document.createElement('canvas');
  off.width = W;
  off.height = H;
  const ctx = off.getContext('2d');
  if (!ctx) {
    return {
      dataUrl: '',
      xPostText: '',
      width: 1200,
      height: 675
    };
  }

  const pal = getPalette(params.theme);
  const { isCrash, activeLang, gameMode } = params;
  const savant = params.savantVerdict;
  const savantLive = !!savant && !savant.fallback;
  const accent = isCrash ? pal.crimson : pal.cyan;

  // Background + blueprint grid
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = pal.grid;
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y < H; y += 40) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // Outer frame
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.strokeRect(26, 26, W - 52, H - 52);

  // Header
  ctx.fillStyle = accent;
  ctx.font = '800 18px "JetBrains Mono", monospace';
  ctx.textAlign = 'left';
  ctx.fillText(
    isCrash ? 'SUBQ // BLACK BOX CRASH REPORT' : 'CONTEXTMAXX // FLIGHT RECORDER CERTIFICATE',
    56,
    74
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = pal.muted;
  ctx.fillText(`${params.isTouchDevice ? 'MOBILE RUN' : 'DESKTOP RUN'}  ·  ${activeLang.toUpperCase()}`, W - 56, 74);
  ctx.textAlign = 'left';

  // Mode badge — LITE MODE vs TRUE 4M · REAL x1
  const modeLabel = gameMode === 'true4m' ? 'TRUE 4M · REAL x1' : 'LITE MODE';
  const modeCol = gameMode === 'true4m' ? pal.magenta : pal.cyan;
  ctx.font = '800 13px "JetBrains Mono", monospace';
  const modeW = ctx.measureText(modeLabel).width + 20;
  ctx.fillStyle = modeCol;
  ctx.beginPath();
  ctx.roundRect(W - 56 - modeW, 88, modeW, 22, 4);
  ctx.fill();
  ctx.fillStyle = '#090A0F';
  ctx.textAlign = 'center';
  ctx.fillText(modeLabel, W - 56 - modeW / 2, 103);
  ctx.textAlign = 'left';

  // Savant badge — VERIFIED BY SUBQ SAVANT vs LOCAL FLIGHT RECORDER
  const savantLabel = savantLive ? 'VERIFIED BY SUBQ SAVANT' : 'LOCAL FLIGHT RECORDER';
  const savantCol = savantLive ? pal.emerald : pal.muted;
  ctx.font = '800 12px "JetBrains Mono", monospace';
  const savW = ctx.measureText(savantLabel).width + 18;
  ctx.strokeStyle = savantCol;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.roundRect(56, 92, savW, 20, 4);
  ctx.stroke();
  ctx.fillStyle = savantCol;
  ctx.textAlign = 'center';
  ctx.fillText(savantLabel, 56 + savW / 2, 106);
  ctx.textAlign = 'left';

  // Ship art
  drawSubQShip(ctx, {
    x: 225,
    y: 330,
    stage: params.shipStage,
    scale: 2.7,
    t: 0,
    alpha: 1,
    theme: params.theme,
    energyShield: 0,
    blockShieldActive: false,
    blockShieldFlash: 0,
    counterFlashTimer: 0,
    chargeLen: 0,
    drones: 0
  });

  const w1 = params.typedWords[0] || (activeLang === 'ru' ? 'начать' : 'start');
  const wLast = params.typedWords[params.typedWords.length - 1] || (activeLang === 'ru' ? 'сингулярность' : 'singularity');
  const displayCallsign = (savant?.callsign || params.callsign || params.nickname || 'ANON').toUpperCase().slice(0, 16);
  const defeated = params.bossesDefeated ?? [];
  const bossesTag = isCrash
    ? `BOSSES: ${(['sol', 'opus', 'subq'] as BossId[]).filter((b) => defeated.includes(b)).map((b) => b.toUpperCase()).join(' · ') || 'NONE'}`
    : `BOSSES DEFEATED: ${(['sol', 'opus', 'subq'] as BossId[]).map((b) => b.toUpperCase()).join(' · ')}`;

  ctx.fillStyle = isCrash ? pal.crimson : pal.gold;
  ctx.font = '800 58px "JetBrains Mono", monospace';
  ctx.fillText(displayCallsign, 430, 208);

  ctx.fillStyle = pal.magenta;
  ctx.font = '700 15px "JetBrains Mono", monospace';
  ctx.fillText(bossesTag, 430, 245);

  // Savant verdict quote (or honest local fallback)
  const quote = savant?.verdict
    ? `“${savant.verdict}”`
    : isCrash
      ? `“Opened with '${w1}', fought to ${formatTokens(params.tokens)} tokens before perimeter breach.”`
      : `“Opened with '${w1}', survived SOL, OPUS & SUBQ, and closed the 4M black box with '${wLast}'."`;

  ctx.fillStyle = pal.text;
  ctx.font = '500 21px "Inter", sans-serif';
  const words = quote.split(' ');
  let line = '';
  let qy = 294;
  for (const w of words) {
    const test = line + w + ' ';
    if (ctx.measureText(test).width > 690) {
      ctx.fillText(line, 430, qy);
      line = w + ' ';
      qy += 30;
    } else {
      line = test;
    }
  }
  ctx.fillText(line, 430, qy);

  // Highlighted words chips
  const highlights = (savant?.highlightedWords ?? []).slice(0, 6);
  if (highlights.length > 0) {
    let hx = 430;
    const hy = qy + 26;
    ctx.font = '800 13px "JetBrains Mono", monospace';
    for (const hw of highlights) {
      const label = `[${hw}]`;
      const hw2 = ctx.measureText(label).width + 14;
      if (hx + hw2 > W - 56) break;
      ctx.strokeStyle = pal.cyan;
      ctx.lineWidth = 1.4;
      ctx.fillStyle = 'rgba(0,229,255,0.10)';
      ctx.beginPath();
      ctx.roundRect(hx, hy, hw2, 22, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = pal.cyan;
      ctx.textAlign = 'center';
      ctx.fillText(label, hx + hw2 / 2, hy + 15.5);
      ctx.textAlign = 'left';
      hx += hw2 + 8;
    }
  }

  // Metrics grid
  const tokenDisplay = gameMode === 'true4m'
    ? `${formatTokens(params.realTokens)} REAL`
    : formatTokens(params.tokens || TARGET_TOKENS);
  const metrics = [
    { k: 'PILOT', v: (params.nickname || displayCallsign), col: pal.text },
    { k: 'TIME', v: mmss(params.runTime || 184.2), col: pal.cyan },
    { k: 'PEAK RANK', v: params.peakRankCode || RANKS[0].code, col: pal.magenta },
    { k: 'TOKENS', v: tokenDisplay, col: pal.gold }
  ];
  metrics.forEach((m, i) => {
    const bx = 56 + i * 276;
    ctx.fillStyle = pal.surface;
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.fillRect(bx, 470, 256, 86);
    ctx.strokeRect(bx, 470, 256, 86);
    ctx.fillStyle = pal.muted;
    ctx.font = '700 13px "JetBrains Mono", monospace';
    ctx.fillText(m.k, bx + 18, 498);
    ctx.fillStyle = m.col;
    ctx.font = '800 28px "JetBrains Mono", monospace';
    ctx.fillText(String(m.v).slice(0, 12), bx + 18, 536);
  });

  // Optional harness stats strip (Stage A2)
  const extraStats: string[] = [];
  if (typeof params.harnessWaves === 'number' && params.harnessWaves > 0) {
    extraStats.push(`HARNESS WAVES ${params.harnessWaves}`);
  }
  if (typeof params.duplicatedWords === 'number' && params.duplicatedWords > 0) {
    extraStats.push(`DUPLICATED WORDS ${params.duplicatedWords}`);
  }
  if (extraStats.length > 0) {
    ctx.fillStyle = pal.violet;
    ctx.font = '800 12px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText(extraStats.join('  ·  '), W / 2, 580);
    ctx.textAlign = 'left';
  }

  ctx.fillStyle = pal.muted;
  ctx.font = '700 15px "JetBrains Mono", monospace';
  ctx.textAlign = 'center';
  ctx.fillText(
    `${gameMode === 'true4m' ? 'REAL-TOKEN MARATHON' : '4,000,000 TOKENS'}  ·  SUBQ SAVANT  ·  @subquadratic #BuiltWithSavant #contest`,
    W / 2,
    618
  );

  const xPostText = isCrash
    ? `Black box crashed in CONTEXTMAXX // 4M at ${formatTokens(params.tokens)} tokens! Callsign: ${displayCallsign} @subquadratic #BuiltWithSavant #contest`
    : `Just ran CONTEXTMAXX // 4M (${gameMode === 'true4m' ? 'TRUE 4M REAL x1' : 'LITE MODE'}) — ${formatTokens(gameMode === 'true4m' ? params.realTokens : params.tokens || TARGET_TOKENS)} tokens in ${mmss(params.runTime || 184.2)}! Peak Rank: ${params.peakRankCode || RANKS[0].code} | Callsign: ${displayCallsign} 🚀 @subquadratic #BuiltWithSavant #contest`;

  return {
    dataUrl: off.toDataURL('image/png'),
    xPostText,
    width: 1200,
    height: 675
  };
}
