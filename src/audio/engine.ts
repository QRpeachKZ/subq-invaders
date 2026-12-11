// Procedural 7-layer Web Audio Synthwave OST + combat SFX engine.
// The engine is deliberately headless-safe: constructing or calling it in an
// environment without AudioContext is a no-op rather than an exception.
import { RANKS } from '../game/constants';

type AudioContextCtor = new () => AudioContext;
type AudioNodeLike = AudioNode & { stop?: (when?: number) => void };

export interface AudioEngine {
  startOST(): void;
  stopOST(): void;
  toggleOST(): boolean;
  setRank(index: number): void;
  setBossMode(on: boolean): void;
  setOstDuck(duck: boolean): void;
  playWarpOutroAudio(): void;
  stopWarpOutroAudio(): void;
  getEq(): readonly number[];
  keyTick(length?: number): void;
  launch(): void;
  bossIntro(): void;
  arm(): void;
  fire(power?: number): void;
  hit(): void;
  deflect(): void;
  dodge(): void;
  block(): void;
  counterBeam(): void;
  explosion(big?: boolean): void;
  error413(): void;
  lightning(): void;
  cryo(): void;
  finisher(): void;
  jam(): void;
  breach(): void;
  upgrade(): void;
  destroy(): void;
  readonly available: boolean;
  readonly running: boolean;
  readonly ostOn: boolean;
}

class SynthwaveAudioEngine implements AudioEngine {
  private actx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private ostGain: GainNode | null = null;
  private ostEnabled = true;
  private ostDucked = false;
  private isRunning = false;
  private step = 0;
  private nextNoteTime = 0;
  private currentRankIdx = 0;
  private bossIntensity = false;
  private schedulerId: ReturnType<typeof setInterval> | null = null;
  private outroNodes: AudioNodeLike[] = [];
  private outroTimers: ReturnType<typeof setTimeout>[] = [];
  private eqLevels = [0.2, 0.2, 0.2, 0.2];
  private destroyed = false;

  private readonly bassSeq = [55, 55, 65.41, 55, 73.42, 55, 65.41, 49];
  private readonly bossBass = [55, 55, 55, 61.74, 65.41, 55, 73.42, 65.41];
  private readonly arpSeq = [220, 261.63, 329.63, 392, 440, 392, 329.63, 261.63];
  private readonly leadSeq = [440, 0, 523.25, 0, 659.25, 587.33, 523.25, 392];

  get available(): boolean {
    return this.ensure();
  }

  get running(): boolean {
    return this.isRunning;
  }

  get ostOn(): boolean {
    return this.ostEnabled;
  }

  private getContextCtor(): AudioContextCtor | null {
    if (typeof window === 'undefined') return null;
    const w = window as Window & { webkitAudioContext?: AudioContextCtor };
    return window.AudioContext ?? w.webkitAudioContext ?? null;
  }

  private ensure(): boolean {
    if (this.destroyed) return false;
    try {
      if (!this.actx) {
        const Ctx = this.getContextCtor();
        if (!Ctx) return false;
        this.actx = new Ctx();
        this.masterGain = this.actx.createGain();
        this.masterGain.gain.value = 0.55;
        this.masterGain.connect(this.actx.destination);
        this.ostGain = this.actx.createGain();
        this.ostGain.gain.value = this.ostEnabled ? 0.36 : 0;
        this.ostGain.connect(this.masterGain);
      }
      if (this.actx.state === 'suspended') void this.actx.resume().catch(() => undefined);
      return true;
    } catch {
      this.actx = null;
      this.masterGain = null;
      this.ostGain = null;
      return false;
    }
  }

  private tone(
    freq: number,
    type: OscillatorType,
    dur: number,
    vol: number,
    slideTo: number | null = null,
    dest: AudioNode | null = null,
    when: number | null = null
  ): void {
    if (!this.ensure() || !this.actx || !this.masterGain) return;
    try {
      const t = when ?? this.actx.currentTime;
      const osc = this.actx.createOscillator();
      const g = this.actx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(1, freq), t);
      if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(Math.max(0.0002, vol), t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(dest ?? this.masterGain);
      osc.start(t);
      osc.stop(t + dur + 0.03);
    } catch {
      // Audio output must never break gameplay.
    }
  }

  private noise(
    dur: number,
    vol: number,
    highpass = 1200,
    dest: AudioNode | null = null,
    when: number | null = null
  ): void {
    if (!this.ensure() || !this.actx || !this.masterGain) return;
    try {
      const t = when ?? this.actx.currentTime;
      const len = Math.max(1, Math.floor(this.actx.sampleRate * dur));
      const buf = this.actx.createBuffer(1, len, this.actx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      const src = this.actx.createBufferSource();
      src.buffer = buf;
      const flt = this.actx.createBiquadFilter();
      flt.type = 'highpass';
      flt.frequency.value = highpass;
      const g = this.actx.createGain();
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(flt);
      flt.connect(g);
      g.connect(dest ?? this.masterGain);
      src.start(t);
      src.stop(t + dur + 0.02);
    } catch {
      // Audio output must never break gameplay.
    }
  }

  private effectiveRank(): number {
    return this.bossIntensity ? Math.max(this.currentRankIdx, 3) : this.currentRankIdx;
  }

  private scheduleStep(step: number, t: number): void {
    if (!this.actx || !this.ostGain) return;
    const r = this.effectiveRank();
    const bpm = RANKS[r].bpm + (this.bossIntensity ? 6 : 0);
    const sixteenth = 60 / bpm / 4;
    const seq = this.bossIntensity ? this.bossBass : this.bassSeq;
    const bassFreq = seq[Math.floor(step / (this.bossIntensity ? 1 : 2)) % seq.length];

    // Layer 1: driving mono synth bass, always present.
    this.tone(bassFreq, 'sawtooth', sixteenth * 0.85, this.bossIntensity ? 0.26 : 0.21, null, this.ostGain, t);
    this.eqLevels[0] = 0.8;

    // Layer 2: kick and snare.
    if (r >= 1 && step % 4 === 0) {
      this.tone(140, 'sine', 0.14, 0.42, 36, this.ostGain, t);
      this.eqLevels[1] = 0.95;
    }
    if (r >= 1 && step % 8 === 4) {
      this.noise(0.13, 0.18, 900, this.ostGain, t);
      this.tone(190, 'triangle', 0.07, 0.16, 80, this.ostGain, t);
    }

    // Layer 3: hats + arpeggio.
    if (r >= 2 && step % 2 === 1) {
      this.noise(0.035, 0.07, 6500, this.ostGain, t);
      this.eqLevels[2] = 0.65;
    }
    if (r >= 3) {
      this.tone(this.arpSeq[step % this.arpSeq.length], 'square', sixteenth * 0.7, 0.07, null, this.ostGain, t);
      this.eqLevels[2] = 0.88;
    }

    // Layer 4: detuned lead.
    if (r >= 4 && step % 2 === 0) {
      const ld = this.leadSeq[Math.floor(step / 2) % this.leadSeq.length];
      if (ld > 0) {
        this.tone(ld, 'sawtooth', sixteenth * 1.6, 0.075, null, this.ostGain, t);
        this.tone(ld * 1.006, 'sawtooth', sixteenth * 1.6, 0.055, null, this.ostGain, t);
        this.eqLevels[3] = 0.92;
      }
    }

    // Layer 5: octave sparkle.
    if (r >= 5 && step % 4 === 2) {
      this.tone(this.arpSeq[(step + 2) % this.arpSeq.length] * 2, 'triangle', 0.12, 0.06, null, this.ostGain, t);
    }

    // Layers 6+7: wide saw stack and full-band finale accents.
    if (r >= 6 && step % 8 === 0) {
      [220, 261.63, 329.63, 440].forEach((f) => this.tone(f, 'sawtooth', 0.24, 0.045, null, this.ostGain, t));
      this.eqLevels = [1, 1, 1, 1];
    }
  }

  private scheduler = (): void => {
    if (!this.isRunning || !this.actx) return;
    const r = this.effectiveRank();
    const bpm = RANKS[r].bpm + (this.bossIntensity ? 6 : 0);
    const sixteenth = 60 / bpm / 4;
    while (this.nextNoteTime < this.actx.currentTime + 0.12) {
      this.scheduleStep(this.step, this.nextNoteTime);
      this.nextNoteTime += sixteenth;
      this.step = (this.step + 1) % 32;
    }
  };

  startOST(): void {
    if (!this.ensure() || !this.actx) return;
    if (this.isRunning) return;
    this.isRunning = true;
    this.nextNoteTime = this.actx.currentTime + 0.04;
    this.schedulerId = setInterval(this.scheduler, 25);
  }

  stopOST(): void {
    this.isRunning = false;
    if (this.schedulerId !== null) clearInterval(this.schedulerId);
    this.schedulerId = null;
  }

  setRank(index: number): void {
    this.currentRankIdx = Math.max(0, Math.min(RANKS.length - 1, Math.floor(index)));
  }

  setBossMode(on: boolean): void {
    this.bossIntensity = Boolean(on);
  }

  setOstDuck(duck: boolean): void {
    this.ostDucked = Boolean(duck);
    if (!this.ostGain || !this.actx) return;
    const target = !this.ostEnabled ? 0 : this.ostDucked ? 0.035 : 0.36;
    this.ostGain.gain.setTargetAtTime(target, this.actx.currentTime, 0.14);
  }

  stopWarpOutroAudio(): void {
    this.outroTimers.forEach((id) => clearTimeout(id));
    this.outroTimers = [];
    this.outroNodes.forEach((node) => {
      try {
        node.stop?.();
      } catch {
        // already stopped
      }
      try {
        node.disconnect();
      } catch {
        // already disconnected
      }
    });
    this.outroNodes = [];
  }

  playWarpOutroAudio(): void {
    this.stopWarpOutroAudio();
    if (!this.ostEnabled || !this.ensure() || !this.actx || !this.masterGain) return;
    try {
      const actx = this.actx;
      const now = actx.currentTime;
      const dur = 3.45;

      const warpBus = actx.createGain();
      warpBus.gain.setValueAtTime(0.001, now);
      warpBus.gain.linearRampToValueAtTime(0.62, now + 0.45);
      warpBus.gain.linearRampToValueAtTime(0.95, now + dur);
      warpBus.gain.exponentialRampToValueAtTime(0.001, now + dur + 0.9);
      warpBus.connect(this.masterGain);
      this.outroNodes.push(warpBus);

      // 1. Dual detuned turbine oscillators.
      const turb1 = actx.createOscillator();
      const turb2 = actx.createOscillator();
      const turbGain = actx.createGain();
      turb1.type = 'sawtooth';
      turb2.type = 'triangle';
      turb1.frequency.setValueAtTime(55, now);
      turb1.frequency.exponentialRampToValueAtTime(620, now + dur);
      turb2.frequency.setValueAtTime(110, now);
      turb2.frequency.exponentialRampToValueAtTime(1240, now + dur);
      turb2.detune.value = 14;
      turbGain.gain.setValueAtTime(0.02, now);
      turbGain.gain.exponentialRampToValueAtTime(0.24, now + dur);
      turb1.connect(turbGain);
      turb2.connect(turbGain);
      turbGain.connect(warpBus);
      turb1.start(now);
      turb2.start(now);
      turb1.stop(now + dur + 0.15);
      turb2.stop(now + dur + 0.15);
      this.outroNodes.push(turb1, turb2, turbGain);

      // 2. Deep sub-bass rumble with LFO vibration.
      const subOsc = actx.createOscillator();
      const subGain = actx.createGain();
      const lfo = actx.createOscillator();
      const lfoGain = actx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(40, now);
      subOsc.frequency.exponentialRampToValueAtTime(95, now + dur);
      subGain.gain.setValueAtTime(0.12, now);
      subGain.gain.linearRampToValueAtTime(0.38, now + dur);
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(7, now);
      lfo.frequency.linearRampToValueAtTime(28, now + dur);
      lfoGain.gain.setValueAtTime(0.04, now);
      lfoGain.gain.linearRampToValueAtTime(0.18, now + dur);
      lfo.connect(lfoGain);
      lfoGain.connect(subGain.gain);
      subOsc.connect(subGain);
      subGain.connect(warpBus);
      subOsc.start(now);
      lfo.start(now);
      subOsc.stop(now + dur + 0.2);
      lfo.stop(now + dur + 0.2);
      this.outroNodes.push(subOsc, subGain, lfo, lfoGain);

      // 3. Bandpass-filtered white-noise jet roar.
      const nLen = Math.max(1, Math.floor(actx.sampleRate * (dur + 0.9)));
      const nBuf = actx.createBuffer(1, nLen, actx.sampleRate);
      const nData = nBuf.getChannelData(0);
      for (let i = 0; i < nLen; i++) nData[i] = Math.random() * 2 - 1;
      const jetSrc = actx.createBufferSource();
      jetSrc.buffer = nBuf;
      const jetFlt = actx.createBiquadFilter();
      jetFlt.type = 'bandpass';
      jetFlt.Q.value = 1.4;
      jetFlt.frequency.setValueAtTime(180, now);
      jetFlt.frequency.exponentialRampToValueAtTime(4200, now + dur);
      jetFlt.frequency.exponentialRampToValueAtTime(900, now + dur + 0.8);
      const jetGain = actx.createGain();
      jetGain.gain.setValueAtTime(0.015, now);
      jetGain.gain.exponentialRampToValueAtTime(0.32, now + dur);
      jetGain.gain.exponentialRampToValueAtTime(0.001, now + dur + 0.85);
      jetSrc.connect(jetFlt);
      jetFlt.connect(jetGain);
      jetGain.connect(warpBus);
      jetSrc.start(now);
      jetSrc.stop(now + dur + 0.88);
      this.outroNodes.push(jetSrc, jetFlt, jetGain);

      // 4. Shimmering harmonic fifths/octaves.
      const shimmerStart = now + 1.65;
      [220, 329.63, 440, 659.25].forEach((freq, idx) => {
        if (!this.actx) return;
        const osc = actx.createOscillator();
        const g = actx.createGain();
        osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(freq, shimmerStart);
        osc.frequency.exponentialRampToValueAtTime(freq * 2.0, now + dur);
        g.gain.setValueAtTime(0.0001, shimmerStart);
        g.gain.linearRampToValueAtTime(0.07, now + dur - 0.1);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur + 0.25);
        osc.connect(g);
        g.connect(warpBus);
        osc.start(shimmerStart);
        osc.stop(now + dur + 0.3);
        this.outroNodes.push(osc, g);
      });

      // 5. Sonic boom at 4M launch.
      const boomId = setTimeout(() => {
        if (!this.ostEnabled || !this.actx) return;
        const bt = this.actx.currentTime;
        this.tone(130, 'sine', 0.55, 0.45, 28, this.masterGain, bt);
        this.tone(880, 'triangle', 0.48, 0.16, 1760, this.masterGain, bt);
        this.tone(1318.5, 'sine', 0.52, 0.12, 2637, this.masterGain, bt);
        this.noise(0.55, 0.26, 600, this.masterGain, bt);
      }, Math.round(dur * 1000));
      this.outroTimers.push(boomId);
    } catch {
      this.stopWarpOutroAudio();
    }
  }

  toggleOST(): boolean {
    this.ostEnabled = !this.ostEnabled;
    if (!this.ostEnabled) this.stopWarpOutroAudio();
    if (this.ostGain && this.actx) {
      const target = this.ostEnabled ? (this.ostDucked ? 0.035 : 0.36) : 0;
      this.ostGain.gain.setTargetAtTime(target, this.actx.currentTime, 0.04);
    }
    if (this.ostEnabled && !this.isRunning) this.startOST();
    return this.ostEnabled;
  }

  getEq(): readonly number[] {
    for (let i = 0; i < 4; i++) this.eqLevels[i] = Math.max(0.15, this.eqLevels[i] * 0.88);
    return this.eqLevels;
  }

  keyTick(length = 1): void {
    this.tone(300 + Math.min(length, 14) * 32, 'triangle', 0.035, 0.055);
  }

  launch(): void {
    this.tone(240, 'sawtooth', 0.36, 0.18, 960);
  }

  bossIntro(): void {
    this.tone(110, 'sawtooth', 0.5, 0.18, 55);
    setTimeout(() => this.tone(165, 'sawtooth', 0.45, 0.16, 75), 320);
  }

  arm(): void {
    this.tone(660, 'triangle', 0.09, 0.12, 990);
  }

  fire(power = 1): void {
    this.tone(520 + power * 90, 'sawtooth', 0.11, 0.11, 180);
  }

  hit(): void {
    this.tone(240, 'square', 0.06, 0.09, 95);
  }

  deflect(): void {
    this.tone(920, 'triangle', 0.07, 0.08, 1280);
  }

  dodge(): void {
    this.tone(420, 'sine', 0.16, 0.14, 1180);
  }

  block(): void {
    this.tone(680, 'triangle', 0.14, 0.18, 260);
    this.noise(0.08, 0.14, 2400);
  }

  counterBeam(): void {
    this.tone(520, 'sawtooth', 0.28, 0.2, 1480);
    this.tone(880, 'triangle', 0.28, 0.16, 1760);
  }

  explosion(big = false): void {
    this.noise(big ? 0.32 : 0.15, big ? 0.26 : 0.14, 300);
    this.tone(big ? 110 : 160, 'sawtooth', big ? 0.3 : 0.14, 0.18, 32);
  }

  error413(): void {
    if (!this.ensure() || !this.actx) return;
    const now = this.actx.currentTime;
    this.tone(880, 'square', 0.055, 0.11, 413, this.masterGain, now);
    this.tone(413, 'sawtooth', 0.065, 0.12, 220, this.masterGain, now + 0.055);
    this.tone(640, 'square', 0.045, 0.09, 310, this.masterGain, now + 0.11);
  }

  lightning(): void {
    this.tone(1280, 'sawtooth', 0.09, 0.12, 420);
    this.noise(0.08, 0.12, 3200);
  }

  cryo(): void {
    this.tone(1400, 'sine', 0.18, 0.1, 720);
  }

  finisher(): void {
    const base = this.actx?.currentTime ?? 0;
    [330, 440, 659.25, 880].forEach((f, i) => this.tone(f, 'triangle', 0.16, 0.09, f * 1.15, null, base + i * 0.03));
  }

  jam(): void {
    this.tone(145, 'sawtooth', 0.16, 0.15, 95);
  }

  breach(): void {
    this.tone(180, 'sawtooth', 0.35, 0.26, 55);
    this.noise(0.25, 0.22, 400);
  }

  upgrade(): void {
    this.tone(523.25, 'triangle', 0.08, 0.11);
    setTimeout(() => this.tone(783.99, 'triangle', 0.12, 0.12), 65);
  }

  destroy(): void {
    this.destroyed = true;
    this.stopOST();
    this.stopWarpOutroAudio();
    if (this.actx && this.actx.state !== 'closed') void this.actx.close().catch(() => undefined);
    this.actx = null;
  }
}

export function createAudioEngine(): AudioEngine {
  return new SynthwaveAudioEngine();
}

export const audioEngine: AudioEngine = createAudioEngine();
export default audioEngine;
