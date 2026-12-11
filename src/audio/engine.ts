// Procedural 7-layer Web Audio Synthwave OST + combat SFX engine.
// The engine is deliberately headless-safe: constructing or calling it in an
// environment without AudioContext is a no-op rather than an exception.
import { RANKS } from '../game/constants';
import type { BossId } from '../game/types';

type AudioContextCtor = new () => AudioContext;
type AudioNodeLike = AudioNode & { stop?: (when?: number) => void };
export type ActiveTrack = 'waves' | 'sol' | 'opus' | 'subq';

export interface AudioEngine {
  startOST(): void;
  stopOST(): void;
  toggleOST(): boolean;
  setRank(index: number): void;
  setBossMode(on: boolean): void;
  setBossTrack(bossId: BossId | null): void;
  getActiveTrack(): ActiveTrack;
  setOstDuck(duck: boolean): void;
  playWarpOutroAudio(): void;
  stopWarpOutroAudio(): void;
  getEq(): readonly number[];
  keyTick(length?: number, isCaps?: boolean): void;
  wordFire(length?: number, isCaps?: boolean, isSpecial?: boolean): void;
  multiKill(count?: number): void;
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
  beam(): void;
  vortex(): void;
  lightning(): void;
  cryo(): void;
  finisher(): void;
  jam(): void;
  breach(): void;
  upgrade(): void;
  harnessSend(): void;
  harnessSpawn(): void;
  destroy(): void;
  readonly available: boolean;
  readonly running: boolean;
  readonly ostOn: boolean;
}

// Pentatonic ladder used by typing ticks and multi-kill arpeggios.
const PENTA = [523.25, 587.33, 659.25, 783.99, 880, 1046.5]; // C5 D5 E5 G5 A5 C6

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
  private activeTrack: ActiveTrack = 'waves';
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
        // Master bus compressor keeps stacked boss layers from clipping.
        const comp =
          typeof this.actx.createDynamicsCompressor === 'function'
            ? this.actx.createDynamicsCompressor()
            : null;
        if (comp) {
          comp.threshold.value = -14;
          comp.knee.value = 22;
          comp.ratio.value = 9;
          comp.attack.value = 0.003;
          comp.release.value = 0.24;
          this.masterGain.connect(comp);
          comp.connect(this.actx.destination);
        } else {
          this.masterGain.connect(this.actx.destination);
        }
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
    when: number | null = null,
    detune = 0
  ): void {
    if (!this.ensure() || !this.actx || !this.masterGain) return;
    try {
      const t = when ?? this.actx.currentTime;
      const osc = this.actx.createOscillator();
      const g = this.actx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(Math.max(1, freq), t);
      if (detune) osc.detune.value = detune;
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
    freq = 1200,
    dest: AudioNode | null = null,
    when: number | null = null,
    filterType: BiquadFilterType = 'highpass'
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
      flt.type = filterType;
      flt.frequency.value = freq;
      if (filterType === 'bandpass') flt.Q.value = 1.1;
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

  // -------------------------------------------------------------------------
  // Boss music tracks
  // -------------------------------------------------------------------------

  /**
   * sol  — GPT 6.2 Sol: 136 BPM Solar Industrial Synth-Rock.
   *        E Phrygian dominant bass riff, stacked saw chords, heavy
   *        kick + snare, fiery brass-like lead.
   * opus — Opus 5.5: 142 BPM Abyssal Darkwave.
   *        D minor octave-jumping sub-bass, polymetric 16th tentacle
   *        arpeggio, acidic resonant square lead, crisp hats.
   * subq — SubQ Singularity: 152 BPM Hyper-Trance Finale.
   *        C# minor double-time bass + kick, shimmering multi-octave
   *        prism arpeggios, epic detuned supersaw lead chords.
   */
  private scheduleTrackStep(step: number, t: number, track: 'sol' | 'opus' | 'subq'): void {
    if (!this.actx || !this.ostGain) return;
    const s16 = 60 / this.trackBpm(track) / 4;

    if (track === 'sol') {
      // E Phrygian dominant riff: E F G A Bb B colour over E.
      const riff = [82.41, 82.41, 87.31, 103.83, 110, 123.47, 110, 103.83];
      this.tone(riff[step % 8], 'sawtooth', s16 * 0.9, 0.22, null, this.ostGain, t);
      this.tone(riff[step % 8] / 2, 'square', s16 * 0.9, 0.1, null, this.ostGain, t);
      // Stacked saw chords on the downbeat of each bar.
      if (step % 8 === 0) {
        const roots = [82.41, 87.31, 103.83, 110];
        roots.forEach((f, i) => {
          this.tone(f, 'sawtooth', s16 * 7, 0.05, null, this.ostGain, t, i % 2 ? 9 : -9);
          this.tone(f * 2, 'sawtooth', s16 * 7, 0.03, null, this.ostGain, t, i % 2 ? -9 : 9);
        });
      }
      // Heavy kick four-on-the-floor + snare on 2 & 4.
      if (step % 4 === 0) this.tone(150, 'sine', 0.13, 0.44, 38, this.ostGain, t);
      if (step % 8 === 4) {
        this.noise(0.13, 0.2, 900, this.ostGain, t);
        this.tone(190, 'triangle', 0.07, 0.16, 80, this.ostGain, t);
      }
      if (step % 2 === 1) this.noise(0.03, 0.06, 7500, this.ostGain, t);
      // Fiery brass lead — saw + triangle stack.
      const brass = [329.63, 0, 392, 0, 493.88, 440, 392, 329.63];
      const bf = brass[Math.floor(step / 2) % 8];
      if (bf > 0 && step % 2 === 0) {
        this.tone(bf, 'sawtooth', s16 * 1.8, 0.075, null, this.ostGain, t);
        this.tone(bf, 'triangle', s16 * 1.8, 0.06, null, this.ostGain, t, 6);
      }
      this.eqLevels = [0.95, 1, 0.8, 0.9];
      return;
    }

    if (track === 'opus') {
      // D minor octave-jumping sub-bass.
      const sub = [73.42, 146.83, 73.42, 146.83, 73.42, 146.83, 146.83, 110];
      this.tone(sub[step % 8], 'sine', s16 * 0.95, 0.3, null, this.ostGain, t);
      this.tone(sub[step % 8] / 2, 'sawtooth', s16 * 0.9, 0.07, null, this.ostGain, t);
      // Hypnotic 16th tentacle arpeggio (D minor, wide span).
      const tent = [146.83, 174.61, 220, 261.63, 293.66, 329.63, 440, 523.25];
      this.tone(tent[step % 8], 'square', s16 * 0.7, 0.05, null, this.ostGain, t);
      // Acidic resonant lead, every other 8th.
      const acid = [293.66, 0, 349.23, 0, 440, 0, 523.25, 0];
      const af = acid[Math.floor(step / 2) % 8];
      if (af > 0 && step % 4 === 0) {
        this.tone(af, 'square', s16 * 3, 0.06, null, this.ostGain, t, 12);
        this.tone(af * 1.007, 'square', s16 * 3, 0.04, null, this.ostGain, t, -12);
      }
      // Crisp hi-hat 16th drive.
      if (step % 2 === 1) this.noise(0.028, 0.05, 8500, this.ostGain, t);
      this.noise(0.02, 0.03, 11000, this.ostGain, t + s16 * 0.5);
      if (step % 4 === 0) this.tone(140, 'sine', 0.12, 0.34, 36, this.ostGain, t);
      if (step % 8 === 4) this.noise(0.11, 0.14, 1000, this.ostGain, t);
      this.eqLevels = [1, 0.7, 0.95, 0.85];
      return;
    }

    // subq — C# minor hyper-trance finale.
    const bass = [138.59, 138.59, 164.81, 138.59, 207.65, 164.81, 138.59, 233.08];
    this.tone(bass[step % 8], 'sawtooth', s16 * 0.85, 0.2, null, this.ostGain, t);
    this.tone(bass[step % 8] / 2, 'square', s16 * 0.85, 0.09, null, this.ostGain, t);
    // Double-time kick.
    if (step % 2 === 0) this.tone(160, 'sine', 0.11, 0.4, 42, this.ostGain, t);
    if (step % 8 === 4) {
      this.noise(0.12, 0.18, 950, this.ostGain, t);
      this.tone(200, 'triangle', 0.06, 0.15, 85, this.ostGain, t);
    }
    this.noise(0.025, step % 4 === 2 ? 0.07 : 0.04, 7800, this.ostGain, t);
    // Shimmering multi-octave prism arpeggio.
    const prism = [277.18, 311.13, 369.99, 415.3, 554.37, 622.25, 739.99, 830.61];
    this.tone(prism[step % 8], 'triangle', s16 * 0.8, 0.06, null, this.ostGain, t);
    if (step % 4 === 2) this.tone(prism[(step + 3) % 8] * 2, 'sine', s16, 0.05, null, this.ostGain, t);
    // Epic detuned supersaw lead chords every bar.
    if (step % 8 === 0) {
      const chord = [277.18, 329.63, 415.3, 554.37]; // C# minor add colour
      chord.forEach((f, i) => {
        this.tone(f, 'sawtooth', s16 * 7.5, 0.045, null, this.ostGain, t, i % 2 ? 11 : -11);
        this.tone(f * 1.005, 'sawtooth', s16 * 7.5, 0.035, null, this.ostGain, t, i % 2 ? -11 : 11);
      });
    }
    this.eqLevels = [0.9, 1, 1, 1];
  }

  private trackBpm(track: 'sol' | 'opus' | 'subq'): number {
    return track === 'sol' ? 136 : track === 'opus' ? 142 : 152;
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
    const track = this.activeTrack;
    const bpm =
      track === 'waves'
        ? RANKS[this.effectiveRank()].bpm + (this.bossIntensity ? 6 : 0)
        : this.trackBpm(track);
    const sixteenth = 60 / bpm / 4;
    while (this.nextNoteTime < this.actx.currentTime + 0.12) {
      if (track === 'waves') this.scheduleStep(this.step, this.nextNoteTime);
      else this.scheduleTrackStep(this.step, this.nextNoteTime, track);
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
    if (on) {
      // Legacy API: entering boss mode defaults to the Sol theme unless a
      // specific boss track was already selected via setBossTrack().
      if (this.activeTrack === 'waves') this.activeTrack = 'sol';
    } else {
      this.activeTrack = 'waves';
    }
    this.bossIntensity = this.activeTrack !== 'waves';
  }

  setBossTrack(bossId: BossId | null): void {
    this.activeTrack = bossId === 'sol' || bossId === 'opus' || bossId === 'subq' ? bossId : 'waves';
    this.bossIntensity = this.activeTrack !== 'waves';
  }

  getActiveTrack(): ActiveTrack {
    return this.activeTrack;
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

  // -------------------------------------------------------------------------
  // SFX — punchy, crisp, arcade-juicy
  // -------------------------------------------------------------------------

  keyTick(length = 1, isCaps = false): void {
    if (!this.ensure() || !this.actx) return;
    const n = Math.max(1, Math.min(length, 16));
    // Pentatonic melodic pluck — pitch climbs with word length so typing
    // fast feels like playing a melodic instrument.
    const base = PENTA[n % PENTA.length];
    const f = isCaps ? base * 2 : base;
    const vol = isCaps ? 0.09 : 0.065;
    this.tone(f, 'triangle', 0.07, vol);
    this.tone(f * 2, 'sine', 0.05, vol * 0.5);
    // Crisp mechanical click transient.
    this.noise(0.014, isCaps ? 0.07 : 0.05, 5200);
    if (isCaps) this.noise(0.02, 0.04, 8000);
  }

  wordFire(length = 1, isCaps = false, isSpecial = false): void {
    if (!this.ensure() || !this.actx) return;
    const power = Math.min(1.6, 0.55 + length * 0.045) * (isCaps ? 1.35 : 1) * (isSpecial ? 1.5 : 1);
    const t = this.actx.currentTime;
    // Sub punch.
    this.tone(170, 'sine', 0.16, 0.3 * power, 48, null, t);
    // Harmonic laser sweep.
    this.tone(340 + length * 18, 'sawtooth', 0.2, 0.14 * power, 1400 + length * 40, null, t);
    this.tone(680 + length * 30, 'square', 0.12, 0.07 * power, 2100, null, t + 0.01);
    // Shimmer tail.
    this.noise(0.22, 0.08 * power, 3400, null, t, 'highpass');
    if (isSpecial) {
      // Extra sparkle arpeggio for special FX words.
      [1046.5, 1318.5, 1568].forEach((f, i) =>
        this.tone(f, 'triangle', 0.14, 0.07 * power, null, null, t + 0.05 + i * 0.045)
      );
    }
  }

  multiKill(count = 2): void {
    if (!this.ensure() || !this.actx) return;
    const n = Math.max(2, Math.min(14, Math.floor(count) || 2));
    const t = this.actx.currentTime;
    // Exhilarating ascending arpeggio scaled by kill count.
    for (let i = 0; i < n; i++) {
      const f = PENTA[Math.min(PENTA.length - 1, i)] * (i >= PENTA.length ? 2 : 1);
      this.tone(f, 'triangle', 0.12, 0.1, null, null, t + i * 0.045);
      this.tone(f * 2, 'sine', 0.1, 0.05, null, null, t + i * 0.045);
    }
    // Celebration chord on big multi-kills.
    if (n >= 6) {
      [523.25, 659.25, 783.99].forEach((f) => this.tone(f, 'sawtooth', 0.3, 0.05, null, null, t + n * 0.045));
    }
    this.noise(0.18, 0.06, 5000, null, t, 'highpass');
  }

  lightning(): void {
    if (!this.ensure() || !this.actx) return;
    const t = this.actx.currentTime;
    // Crackling high-voltage snap.
    this.noise(0.06, 0.24, 2800, null, t);
    // Dual FM-style zap arcs.
    this.tone(1900, 'sawtooth', 0.07, 0.16, 220, null, t);
    this.tone(2600, 'square', 0.05, 0.1, 340, null, t + 0.035);
    // Resonant spark noise tail.
    this.noise(0.2, 0.1, 5200, null, t + 0.05, 'highpass');
    this.tone(120, 'sine', 0.18, 0.18, 45, null, t);
  }

  explosion(big = false): void {
    if (!this.ensure() || !this.actx) return;
    const t = this.actx.currentTime;
    // Cinematic deep sub-drop.
    this.tone(big ? 130 : 120, 'sine', big ? 0.6 : 0.4, big ? 0.5 : 0.36, big ? 24 : 28, null, t);
    // Mid crunch.
    this.noise(big ? 0.4 : 0.22, big ? 0.3 : 0.2, 700, null, t, 'lowpass');
    this.tone(big ? 220 : 180, 'sawtooth', big ? 0.3 : 0.18, 0.16, 40, null, t);
    // Wide filtered blast tail.
    this.noise(big ? 0.7 : 0.4, big ? 0.16 : 0.1, big ? 900 : 1400, null, t + 0.05, 'bandpass');
  }

  cryo(): void {
    if (!this.ensure() || !this.actx) return;
    const t = this.actx.currentTime;
    // Crystalline detuned bell shimmer.
    [1600, 2400, 3200].forEach((f, i) =>
      this.tone(f, 'sine', 0.4, 0.09, null, null, t + i * 0.02, i % 2 ? 7 : -7)
    );
    // Glassy ice shatter.
    this.noise(0.28, 0.12, 6800, null, t, 'highpass');
    this.tone(4800, 'triangle', 0.16, 0.05, 7200, null, t + 0.03);
  }

  beam(): void {
    if (!this.ensure() || !this.actx) return;
    const t = this.actx.currentTime;
    // Heavy sci-fi railgun discharge.
    this.tone(180, 'sawtooth', 0.22, 0.22, 60, null, t);
    this.noise(0.16, 0.2, 2000, null, t, 'bandpass');
    // Slicing low-mid saw sweep.
    this.tone(220, 'sawtooth', 0.26, 0.14, 1500, null, t + 0.02);
    this.tone(440, 'square', 0.2, 0.08, 2400, null, t + 0.03);
  }

  vortex(): void {
    if (!this.ensure() || !this.actx) return;
    const t = this.actx.currentTime;
    // Gravity-well reverse sweep (pitch rises as space collapses inward).
    this.tone(70, 'sawtooth', 0.42, 0.2, 640, null, t);
    this.tone(140, 'sine', 0.42, 0.16, 320, null, t);
    // Deep implosion thump at the singularity.
    this.tone(95, 'sine', 0.4, 0.4, 26, null, t + 0.34);
    this.noise(0.45, 0.14, 500, null, t + 0.3, 'lowpass');
  }

  harnessSend(): void {
    if (!this.ensure() || !this.actx) return;
    const t = this.actx.currentTime;
    // Futuristic data-uplink telemetry chirps — ascending packet blips.
    [1244, 1661, 2217, 2959].forEach((f, i) =>
      this.tone(f, 'square', 0.05, 0.07, null, null, t + i * 0.055)
    );
    this.tone(3729, 'sine', 0.09, 0.06, null, null, t + 0.24);
    this.noise(0.12, 0.03, 6000, null, t, 'highpass');
  }

  harnessSpawn(): void {
    if (!this.ensure() || !this.actx) return;
    const t = this.actx.currentTime;
    // Opponent wave received — descending-confirm telemetry motif.
    [987, 740, 554].forEach((f, i) =>
      this.tone(f, 'triangle', 0.07, 0.09, null, null, t + i * 0.06)
    );
    this.tone(1108, 'sine', 0.14, 0.08, null, null, t + 0.2);
    this.noise(0.1, 0.03, 4500, null, t + 0.18, 'highpass');
  }

  launch(): void {
    this.tone(240, 'sawtooth', 0.36, 0.18, 960);
    this.tone(120, 'sine', 0.4, 0.2, 480);
    this.noise(0.3, 0.1, 2000, null, null, 'bandpass');
  }

  bossIntro(): void {
    const t = this.actx?.currentTime ?? 0;
    this.tone(110, 'sawtooth', 0.5, 0.18, 55, null, t);
    this.tone(55, 'sine', 0.55, 0.24, 40, null, t);
    this.noise(0.4, 0.12, 800, null, t + 0.05, 'lowpass');
    setTimeout(() => {
      const bt = this.actx?.currentTime ?? 0;
      this.tone(165, 'sawtooth', 0.45, 0.16, 75, null, bt);
      this.tone(82.5, 'square', 0.4, 0.12, 55, null, bt);
    }, 320);
  }

  arm(): void {
    this.tone(660, 'triangle', 0.09, 0.12, 990);
    this.tone(1320, 'sine', 0.07, 0.06, null);
  }

  fire(power = 1): void {
    this.tone(520 + power * 90, 'sawtooth', 0.11, 0.11, 180);
    this.tone(1040 + power * 120, 'square', 0.07, 0.05, 400);
  }

  hit(): void {
    this.tone(240, 'square', 0.06, 0.09, 95);
    this.noise(0.05, 0.07, 3000);
  }

  deflect(): void {
    this.tone(920, 'triangle', 0.07, 0.08, 1280);
    this.tone(1840, 'sine', 0.06, 0.05, 2400);
  }

  dodge(): void {
    this.tone(420, 'sine', 0.16, 0.14, 1180);
    this.noise(0.14, 0.05, 2400, null, null, 'bandpass');
  }

  block(): void {
    this.tone(680, 'triangle', 0.14, 0.18, 260);
    this.tone(340, 'square', 0.1, 0.1, 140);
    this.noise(0.08, 0.14, 2400);
  }

  counterBeam(): void {
    this.tone(520, 'sawtooth', 0.28, 0.2, 1480);
    this.tone(880, 'triangle', 0.28, 0.16, 1760);
    this.noise(0.24, 0.1, 3200, null, null, 'highpass');
  }

  error413(): void {
    if (!this.ensure() || !this.actx) return;
    const now = this.actx.currentTime;
    this.tone(880, 'square', 0.055, 0.11, 413, this.masterGain, now);
    this.tone(413, 'sawtooth', 0.065, 0.12, 220, this.masterGain, now + 0.055);
    this.tone(640, 'square', 0.045, 0.09, 310, this.masterGain, now + 0.11);
    this.noise(0.09, 0.05, 4000, this.masterGain, now + 0.11);
  }

  finisher(): void {
    const base = this.actx?.currentTime ?? 0;
    [330, 440, 659.25, 880].forEach((f, i) => {
      this.tone(f, 'triangle', 0.16, 0.09, f * 1.15, null, base + i * 0.03);
      this.tone(f * 2, 'sine', 0.14, 0.05, f * 2.3, null, base + i * 0.03);
    });
    this.noise(0.3, 0.08, 4200, null, base + 0.1, 'highpass');
  }

  jam(): void {
    this.tone(145, 'sawtooth', 0.16, 0.15, 95);
    this.tone(72.5, 'square', 0.18, 0.14, 60);
    this.noise(0.14, 0.09, 1200, null, null, 'bandpass');
  }

  breach(): void {
    this.tone(180, 'sawtooth', 0.35, 0.26, 55);
    this.tone(90, 'sine', 0.45, 0.3, 30);
    this.noise(0.3, 0.22, 400);
    this.noise(0.4, 0.12, 2400, null, null, 'bandpass');
  }

  upgrade(): void {
    const t = this.actx?.currentTime ?? 0;
    this.tone(523.25, 'triangle', 0.08, 0.11, null, null, t);
    this.tone(783.99, 'triangle', 0.12, 0.12, null, null, t + 0.065);
    this.tone(1046.5, 'sine', 0.16, 0.08, null, null, t + 0.13);
    this.noise(0.1, 0.04, 6000, null, t + 0.06, 'highpass');
  }

  destroy(): void {
    this.destroyed = true;
    this.stopOST();
    this.stopWarpOutroAudio();
    if (this.actx && this.actx.state !== 'closed') void this.actx.close().catch(() => undefined);
    this.actx = null;
    this.masterGain = null;
    this.ostGain = null;
  }
}

export function createAudioEngine(): AudioEngine {
  return new SynthwaveAudioEngine();
}

export const audioEngine: AudioEngine = createAudioEngine();
export default audioEngine;
