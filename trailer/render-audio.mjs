// render-audio.mjs — synthesize the 32.0s 128-BPM Synthwave/Cyberpunk soundtrack
// via Playwright Chromium OfflineAudioContext -> trailer/raw/soundtrack.wav
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, 'raw', 'soundtrack.wav');
const CHROME = process.env.CHROME_PATH
  || `${process.env.HOME}/.cache/ms-playwright/chromium-1243/chrome-linux64/chrome`;

const AUDIO_FN = `(async () => {
  const SR = 44100, DUR = 32.0;
  const N = Math.floor(SR * DUR);
  const ctx = new OfflineAudioContext(2, N, SR);
  const BEAT = 60 / 128;          // 0.46875 s
  const S16 = BEAT / 4;           // 16th note

  // ---------- master bus ----------
  const master = ctx.createGain(); master.gain.value = 0.9;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14; comp.knee.value = 22; comp.ratio.value = 5;
  comp.attack.value = 0.004; comp.release.value = 0.18;
  master.connect(comp); comp.connect(ctx.destination);

  // ---------- reverb (generated impulse) ----------
  const IRLEN = Math.floor(SR * 1.7);
  const ir = ctx.createBuffer(2, IRLEN, SR);
  for (let c = 0; c < 2; c++) {
    const d = ir.getChannelData(c);
    for (let i = 0; i < IRLEN; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / IRLEN, 2.6);
    }
  }
  const conv = ctx.createConvolver(); conv.buffer = ir;
  const revOut = ctx.createGain(); revOut.gain.value = 0.4;
  conv.connect(revOut); revOut.connect(master);
  function send(node, amt) {
    const g = ctx.createGain(); g.gain.value = amt;
    node.connect(g); g.connect(conv); return g;
  }

  // ---------- shared noise buffer ----------
  const nbuf = ctx.createBuffer(1, SR * 2, SR);
  { const d = nbuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }

  const mtof = m => 440 * Math.pow(2, (m - 69) / 12);

  // ---------- instruments ----------
  function kick(t, v = 1) {
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(155, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.11);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.95 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.30);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + 0.32);
    // click
    const n = ctx.createBufferSource(); n.buffer = nbuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 4000;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.25 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.02);
    n.connect(hp); hp.connect(ng); ng.connect(master);
    n.start(t); n.stop(t + 0.03);
  }

  function snare(t, v = 1) {
    const n = ctx.createBufferSource(); n.buffer = nbuf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass';
    bp.frequency.value = 1900; bp.Q.value = 0.9;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.5 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
    n.connect(bp); bp.connect(g); g.connect(master); send(g, 0.35);
    n.start(t); n.stop(t + 0.2);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = 195;
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.28 * v, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    o.connect(og); og.connect(master);
    o.start(t); o.stop(t + 0.1);
  }

  function hat(t, open = false, v = 1) {
    const n = ctx.createBufferSource(); n.buffer = nbuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7800;
    const g = ctx.createGain();
    const dec = open ? 0.3 : 0.045;
    g.gain.setValueAtTime(0.16 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dec);
    n.connect(hp); hp.connect(g); g.connect(master); send(g, 0.06);
    n.start(t); n.stop(t + dec + 0.02);
  }

  // sidechain pump bus for bass/pads
  const pump = ctx.createGain(); pump.gain.value = 1; pump.connect(master);
  function pumpDip(t) {
    pump.gain.cancelScheduledValues(t);
    pump.gain.setValueAtTime(0.45, t);
    pump.gain.linearRampToValueAtTime(1, t + 0.24);
  }

  function bassNote(t, midi, dur, v = 1, cutoff = 900) {
    const f = mtof(midi);
    const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
    const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = f / 2;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 7;
    lp.frequency.setValueAtTime(cutoff * 1.6, t);
    lp.frequency.exponentialRampToValueAtTime(Math.max(cutoff * 0.4, 60), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.34 * v, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + Math.min(dur, 0.32));
    o.connect(lp); o2.connect(lp); lp.connect(g); g.connect(pump);
    send(g, 0.12);
    o.start(t); o.stop(t + dur + 0.05);
    o2.start(t); o2.stop(t + dur + 0.05);
  }

  function leadNote(t, midi, dur, v = 1, bright = 1) {
    const f = mtof(midi);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.value = 5200 * bright; lp.Q.value = 1.2;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.linearRampToValueAtTime(1, t + 0.015);
    env.gain.setValueAtTime(1, t + Math.max(0.02, dur - 0.08));
    env.gain.exponentialRampToValueAtTime(0.001, t + dur + 0.12);
    lp.connect(env); env.connect(master); send(env, 0.3);
    for (const det of [-14, -5, 5, 14]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.value = f; o.detune.value = det;
      const g = ctx.createGain(); g.gain.value = 0.09 * v;
      o.connect(g); g.connect(lp);
      o.start(t); o.stop(t + dur + 0.15);
    }
  }

  function padChord(t, midis, dur, v = 1) {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1150; lp.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.16 * v, t + Math.min(0.5, dur * 0.25));
    g.gain.setValueAtTime(0.16 * v, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.4);
    lp.connect(g); g.connect(pump); send(g, 0.55);
    for (const m of midis) {
      const f = mtof(m);
      for (const det of [-9, 9]) {
        const o = ctx.createOscillator(); o.type = 'sawtooth';
        o.frequency.value = f; o.detune.value = det;
        const og = ctx.createGain(); og.gain.value = 0.5;
        o.connect(og); og.connect(lp);
        o.start(t); o.stop(t + dur + 0.5);
      }
    }
  }

  function arpNote(t, midi, v = 1, type = 'sawtooth') {
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = mtof(midi);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.11 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    o.connect(lp); lp.connect(g); g.connect(master); send(g, 0.22);
    o.start(t); o.stop(t + 0.18);
  }

  function pluck(t, midi, v = 1) {
    const f = mtof(midi);
    const o = ctx.createOscillator(); o.type = 'triangle'; o.frequency.value = f;
    const o2 = ctx.createOscillator(); o2.type = 'sawtooth'; o2.frequency.value = f * 2;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.setValueAtTime(5000, t);
    lp.frequency.exponentialRampToValueAtTime(800, t + 0.22);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.2 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    o.connect(lp); o2.connect(lp); lp.connect(g); g.connect(master); send(g, 0.3);
    o.start(t); o.stop(t + 0.26); o2.start(t); o2.stop(t + 0.26);
  }

  function riser(t0, t1, v = 1) {
    const n = ctx.createBufferSource(); n.buffer = nbuf; n.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
    bp.frequency.setValueAtTime(300, t0);
    bp.frequency.exponentialRampToValueAtTime(9500, t1);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.4 * v, t0 + (t1 - t0) * 0.7);
    g.gain.linearRampToValueAtTime(0.0001, t1 + 0.05);
    n.connect(bp); bp.connect(g); g.connect(master); send(g, 0.4);
    n.start(t0); n.stop(t1 + 0.1);
    // rising supersaw shimmer
    const notes = [57, 60, 64, 67, 71, 74, 76, 79];
    const step = (t1 - t0) / notes.length;
    notes.forEach((m, i) => {
      const t = t0 + i * step;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      o.frequency.value = mtof(m);
      const og = ctx.createGain();
      og.gain.setValueAtTime(0.0001, t);
      og.gain.linearRampToValueAtTime(0.05 * v, t + step * 0.8);
      og.gain.exponentialRampToValueAtTime(0.001, t + step * 1.4);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
      lp.frequency.setValueAtTime(800 + i * 700, t);
      o.connect(og); og.connect(lp); lp.connect(master); send(lp, 0.3);
      o.start(t); o.stop(t + step * 1.6);
    });
  }

  function impact(t, v = 1) {
    const o = ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(120 * v, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 0.55);
    const g = ctx.createGain();
    g.gain.setValueAtTime(1.0 * v, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.75);
    o.connect(g); g.connect(master);
    o.start(t); o.stop(t + 0.8);
    const n = ctx.createBufferSource(); n.buffer = nbuf;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 900;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.55 * v, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    n.connect(hp); hp.connect(ng); ng.connect(master); send(ng, 0.5);
    n.start(t); n.stop(t + 1.0);
    kick(t, 1.2 * v);
  }

  function shimmerChord(t, midis, dur = 3.2) {
    for (const m of midis) {
      const f = mtof(m);
      for (const det of [-18, -7, 7, 18]) {
        const o = ctx.createOscillator(); o.type = 'sawtooth';
        o.frequency.value = f; o.detune.value = det;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
        lp.frequency.setValueAtTime(1400, t);
        lp.frequency.linearRampToValueAtTime(6800, t + 0.8);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(0.055, t + 0.35);
        g.gain.setValueAtTime(0.055, t + dur * 0.6);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(lp); lp.connect(master); send(lp, 0.65);
        o.start(t); o.stop(t + dur + 0.3);
      }
    }
  }

  // ================= SECTION 0 : INTRO 0.00 - 3.75 =================
  {
    const t0 = 0, t1 = 3.75;
    // obsidian drone A1 + E2 + A2
    for (const [m, v] of [[33, 0.5], [40, 0.3], [45, 0.35]]) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = mtof(m);
      const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = mtof(m);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 300; lp.Q.value = 4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.22 * v * 2, t0 + 0.8);
      g.gain.setValueAtTime(0.22 * v * 2, t1 - 0.4);
      g.gain.linearRampToValueAtTime(0.0001, t1 + 0.05);
      o.connect(lp); o2.connect(lp); lp.connect(g); g.connect(master); send(g, 0.4);
      o.start(t0); o.stop(t1 + 0.2); o2.start(t0); o2.stop(t1 + 0.2);
    }
    // filter-sweeping 16th bass riff (A minor)
    const riff = [33, 33, 36, 33, 40, 33, 31, 33, 33, 36, 38, 36, 40, 43, 40, 33];
    for (let i = 0; i < 16 * 6; i++) {
      const t = t0 + i * S16;
      if (t >= t1 - 0.05) break;
      const cutoff = 200 + (t - t0) / (t1 - t0) * 2600;
      bassNote(t, riff[i % 16], S16 * 0.95, 0.8, cutoff);
    }
    // rising snare roll from 2.1s
    for (let i = 0; i < 14; i++) {
      const t = 2.1 + i * S16;
      snare(t, 0.25 + i * 0.05);
      hat(t, false, 0.5 + i * 0.04);
    }
    // last 0.6s: 32nd-ish snare density
    for (let i = 0; i < 12; i++) {
      const t = t1 - 0.6 + i * S16 * 0.5;
      snare(t, 0.75);
    }
    riser(2.7, t1 - 0.02, 1.1);
    impact(t1, 1.15);
  }

  // ================= SECTION 1 : MAIN GROOVE 3.75 - 9.375 =================
  {
    const t0 = 3.75, t1 = 9.375;
    const chords = [ // Am, F, C  (midi roots for bass + pad tones)
      { pad: [57, 60, 64, 69], bass: 33, arp: [57, 60, 64, 69, 72, 76] },
      { pad: [53, 57, 60, 65], bass: 29, arp: [53, 57, 60, 65, 69, 72] },
      { pad: [55, 60, 64, 67], bass: 36, arp: [55, 60, 64, 67, 72, 76] },
    ];
    const bars = 3;
    for (let b = 0; b < bars; b++) {
      const bt = t0 + b * 4 * BEAT;
      const ch = chords[b];
      padChord(bt, ch.pad, 4 * BEAT + 0.1, 0.9);
      for (let beat = 0; beat < 4; beat++) {
        const t = bt + beat * BEAT;
        kick(t, 1); pumpDip(t);
        if (beat === 1 || beat === 3) snare(t, 0.9);
        hat(t + BEAT / 2, beat === 3, 0.9);
      }
      for (let s = 0; s < 16; s++) {
        const t = bt + s * S16;
        const off = [0, 0, 0, 12, 0, 0, 7, 0, 0, 12, 0, 0, 7, 0, 10, 12][s];
        bassNote(t, ch.bass + off, S16 * 0.95, s % 4 === 0 ? 1 : 0.75, 750);
        arpNote(t, ch.arp[s % ch.arp.length] + 12, s % 2 ? 0.8 : 1);
        hat(t, false, s % 4 === 2 ? 0.8 : 0.45);
      }
    }
    // soaring lead phrase (A minor)
    const lead = [
      [0, 76, 0.5], [0.5, 79, 0.5], [1, 81, 1.0], [2, 79, 0.5], [2.5, 76, 0.5],
      [3, 74, 1.0],
      [4, 77, 0.5], [4.5, 81, 0.5], [5, 84, 1.0], [6, 81, 0.5], [6.5, 79, 0.5],
      [7, 77, 1.0],
      [8, 79, 0.5], [8.5, 84, 0.5], [9, 86, 1.0], [10, 84, 0.5], [10.5, 81, 0.5],
      [11, 79, 1.0],
    ];
    for (const [bo, m, d] of lead) {
      leadNote(t0 + bo * BEAT, m, d * BEAT * 0.95, 0.9);
    }
  }

  // ================= SECTION 2 : BOSS 01 SOL 9.375 - 13.125 =================
  {
    const t0 = 9.375, t1 = 13.125;
    impact(t0, 0.9);
    // E Phrygian solar riff: E F G# A B C D
    const riff = [64, 65, 68, 69, 71, 69, 68, 64, 60, 62, 64, 65, 67, 65, 64, 62];
    for (let i = 0; i < 16; i++) {
      const t = t0 + i * BEAT / 2; // 8ths
      leadNote(t, riff[i], BEAT * 0.42, 1.0, 1.15);
    }
    // octave-driving bass
    for (let i = 0; i < 16; i++) {
      const t = t0 + i * BEAT / 2;
      const m = (i % 8 < 4 ? 40 : 52); // E2 / E3
      bassNote(t, m, BEAT * 0.4, 0.95, 1100);
    }
    padChord(t0, [52, 55, 59, 62], 8 * BEAT, 0.7); // Em add colour
    for (let beat = 0; beat < 8; beat++) {
      const t = t0 + beat * BEAT;
      kick(t, 1); pumpDip(t);
      if (beat % 2 === 1) snare(t, 1);
      hat(t + BEAT / 2, false, 0.9);
      hat(t + BEAT / 4, false, 0.4); hat(t + 3 * BEAT / 4, false, 0.4);
    }
    for (let s = 0; s < 32; s++) arpNote(t0 + s * S16, [52, 55, 59, 64, 67, 71][s % 6] + 12, 0.7);
  }

  // ================= SECTION 3 : BOSS 02 OPUS 13.125 - 16.875 =================
  {
    const t0 = 13.125, t1 = 16.875;
    impact(t0, 0.9);
    // D minor darkwave: octave bass D2/D3, tentacle arp
    const arpNotes = [62, 65, 69, 74, 77, 74, 69, 65];
    for (let s = 0; s < 32; s++) {
      const t = t0 + s * S16;
      arpNote(t, arpNotes[s % 8] + (s % 16 >= 8 ? 12 : 0), 0.75, 'sawtooth');
    }
    for (let i = 0; i < 16; i++) {
      const t = t0 + i * BEAT / 2;
      bassNote(t, i % 2 ? 38 : 50, BEAT * 0.42, 1.0, 800); // D2/D3 octaves
    }
    padChord(t0, [50, 53, 57, 60], 8 * BEAT, 0.85);
    padChord(t0 + 4 * BEAT, [46, 53, 57, 62], 4 * BEAT, 0.7);
    for (let beat = 0; beat < 8; beat++) {
      const t = t0 + beat * BEAT;
      kick(t, 1); pumpDip(t);
      if (beat % 2 === 1) { snare(t, 1.1); }
      hat(t + BEAT / 2, false, 0.85);
    }
    // sparse dark lead
    leadNote(t0 + 0 * BEAT, 74, BEAT * 1.8, 0.8, 0.8);
    leadNote(t0 + 4 * BEAT, 72, BEAT * 1.8, 0.8, 0.8);
  }

  // ================= SECTION 4 : BOSS 03 SUBQ 16.875 - 20.625 =================
  {
    const t0 = 16.875, t1 = 20.625;
    impact(t0, 1.0);
    // C# minor hyper-trance double-time drive
    for (let s = 0; s < 64; s++) {
      const t = t0 + s * S16;
      const seq = [37, 37, 40, 37, 43, 40, 37, 36];
      bassNote(t, seq[s % 8], S16 * 0.9, s % 2 ? 0.8 : 1, 950);
    }
    // prismatic arps (C# minor + shimmer)
    const arp = [61, 64, 68, 73, 76, 73, 68, 64, 61, 65, 68, 72, 76, 79, 76, 72];
    for (let s = 0; s < 64; s++) {
      arpNote(t0 + s * S16, arp[s % 16] + 12, s % 4 === 0 ? 1 : 0.7);
    }
    padChord(t0, [49, 52, 56, 61], 8 * BEAT, 0.8);
    for (let beat = 0; beat < 8; beat++) {
      const t = t0 + beat * BEAT;
      kick(t, 1); pumpDip(t);
      snare(t + BEAT / 2, 0.55); // rolling offbeat snare
      if (beat % 2 === 1) snare(t, 0.9);
      for (let q = 0; q < 4; q++) hat(t + q * BEAT / 4, false, q % 2 ? 0.7 : 0.4);
    }
    // supersaw stabs
    for (let i = 0; i < 8; i++) {
      const t = t0 + i * BEAT + BEAT / 2;
      for (const m of [61, 64, 68]) leadNote(t, m, 0.09, 0.5, 1.3);
    }
  }

  // ================= SECTION 5 : SHOWCASE 20.625 - 26.25 =================
  {
    const t0 = 20.625, t1 = 26.25;
    const chords = [
      { pad: [57, 60, 64, 71], bass: 33, arp: [57, 60, 64, 69, 72, 76] },  // Am9
      { pad: [53, 57, 60, 65, 69], bass: 29, arp: [53, 57, 60, 65, 69, 72] }, // Fmaj9
      { pad: [55, 60, 64, 67, 71], bass: 31, arp: [55, 60, 64, 67, 71, 74] }, // G
    ];
    for (let b = 0; b < 3; b++) {
      const bt = t0 + b * 4 * BEAT;
      const ch = chords[b];
      padChord(bt, ch.pad, 4 * BEAT + 0.1, 1.0);
      for (let beat = 0; beat < 4; beat++) {
        const t = bt + beat * BEAT;
        kick(t, 1); pumpDip(t);
        if (beat === 1 || beat === 3) snare(t, 0.9);
        hat(t + BEAT / 2, beat === 3, 0.95);
      }
      for (let s = 0; s < 16; s++) {
        const t = bt + s * S16;
        bassNote(t, ch.bass + [0,0,12,0,0,0,7,0,0,12,0,0,10,0,12,0][s], S16 * 0.95, 0.9, 850);
        arpNote(t, ch.arp[s % ch.arp.length] + 12, s % 2 ? 0.7 : 1);
        hat(t, false, s % 4 === 2 ? 0.75 : 0.4);
        if (s % 8 === 4) pluck(t, ch.arp[(s + 3) % ch.arp.length] + 24, 0.8);
      }
    }
    const lead = [
      [0, 76, 0.5], [0.75, 79, 0.5], [1.5, 84, 0.75], [2.5, 81, 0.5],
      [4, 81, 0.5], [4.75, 84, 0.5], [5.5, 89, 0.75], [6.5, 84, 0.5],
      [8, 79, 0.5], [8.75, 83, 0.5], [9.5, 86, 0.75], [10.5, 83, 0.5], [11, 79, 1],
    ];
    for (const [bo, m, d] of lead) leadNote(t0 + bo * BEAT, m, d * BEAT * 0.95, 0.75, 1.1);
  }

  // ================= SECTION 6 : WARP FINALE 26.25 - 32.0 =================
  {
    const t0 = 26.25, drop = 28.125;
    // warp riser
    riser(t0, drop - 0.01, 1.2);
    // accelerating snare roll
    let t = t0 + 0.5;
    let iv = S16;
    while (t < drop - 0.05) {
      snare(t, 0.4 + (t - t0) / (drop - t0) * 0.6);
      t += iv;
      if (t > t0 + 1.2) iv *= 0.92;
      iv = Math.max(iv, S16 * 0.5);
    }
    // tom-like pitched hits
    for (let i = 0; i < 8; i++) {
      const tt = t0 + i * BEAT;
      bassNote(tt, 45 + i, BEAT * 0.9, 0.8, 500);
    }
    // sonic boom
    impact(drop, 1.35);
    // bright shimmering supersaw finale chord: A major add9
    shimmerChord(drop, [57, 61, 64, 68, 71, 76], 3.4);
    // sparkle arp tail
    const sp = [81, 85, 88, 93, 96, 93, 88, 85];
    for (let i = 0; i < 16; i++) {
      const tt = drop + 0.25 + i * S16 * 2;
      if (tt > 31.4) break;
      arpNote(tt, sp[i % 8], 0.55 * (1 - (tt - drop) / 4));
    }
    // master fade to silence by 32.0
    master.gain.setValueAtTime(0.9, 30.2);
    master.gain.linearRampToValueAtTime(0.0001, 32.0);
  }

  // ---------- render + normalize to -1 dBFS ----------
  const buf = await ctx.startRendering();
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  let peak = 0;
  for (let i = 0; i < L.length; i++) {
    const p = Math.max(Math.abs(L[i]), Math.abs(R[i]));
    if (p > peak) peak = p;
  }
  const scale = peak > 0 ? 0.8913 / peak : 1;
  const pcm = new Int16Array(N * 2);
  for (let i = 0; i < N; i++) {
    pcm[i * 2] = Math.max(-32768, Math.min(32767, Math.round(L[i] * scale * 32767)));
    pcm[i * 2 + 1] = Math.max(-32768, Math.min(32767, Math.round(R[i] * scale * 32767)));
  }
  // WAV encode
  const dataLen = pcm.length * 2;
  const ab = new ArrayBuffer(44 + dataLen);
  const dv = new DataView(ab);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); dv.setUint32(4, 36 + dataLen, true); ws(8, 'WAVE');
  ws(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true);
  dv.setUint16(22, 2, true); dv.setUint32(24, SR, true);
  dv.setUint32(28, SR * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  ws(36, 'data'); dv.setUint32(40, dataLen, true);
  new Int16Array(ab, 44).set(pcm);
  const u8 = new Uint8Array(ab);
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) {
    bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  }
  return btoa(bin);
})()`;

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  env: {
    ...process.env,
    LD_LIBRARY_PATH: `${process.env.HOME}/.local/chrome-libs/usr/lib/x86_64-linux-gnu:${process.env.HOME}/.local/chrome-libs/lib/x86_64-linux-gnu:${process.env.LD_LIBRARY_PATH || ''}`,
  },
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage();
const b64 = await page.evaluate(AUDIO_FN);
await browser.close();

const wav = Buffer.from(b64, 'base64');
mkdirSync(join(HERE, 'raw'), { recursive: true });
writeFileSync(OUT, wav);
console.log(`wrote ${OUT} (${(wav.length / 1024 / 1024).toFixed(2)} MB)`);
