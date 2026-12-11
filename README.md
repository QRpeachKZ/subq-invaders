# SUBQ // INVADERS — CONTEXTMAXX 4M

A fast-paced top-down typing shooter built for **The Contextmaxxing Competition** (*Most Viral*). Fill a **4,000,000-token** context buffer in a 3–4 minute adrenaline speedrun while blasting voxel invaders with everything you type — then let **SubQ Savant** deliver your final verdict on what you actually said.

**Live demo:** https://qrpeachkz.github.io/subq-invaders/

---

## Features

- **Real-time semantic judging** — every word you type can be scored live by **SubQ Snap** (`subq-snap-latest`), which boosts your combo for coherent play and warns on spam.
- **Boss Rush with a hard 2-minute ceiling** — three bosses at `512K`, `1M`, and `4M` tokens, each guaranteed to collapse by the `02:00` boss clock via escalating enrage phases.
- **Arcade callsign & flight recorder certificate** — end every run with a personalized nickname, a 1200×675 PNG certificate, and a one-tap X post.
- **Synthwave OST** — a procedural 7-layer Web Audio soundtrack that accelerates with your style rank (`D → SSS`).
- **Full mobile support** — zero-clip viewport handling, docked arcade keyboard or native mode, and EN/RU auto-detection.

---

## Game Modes

### LITE MODE
The arcade speedrun. Classic **DMC style multipliers** (`x1 → x1000`) drive token progress toward 4M in 3–4 minutes. Boss milestones at 512K / 1M / 4M. Auto-upgrades cycle through Repair → Drone → Railgun → Energy Shield → Overdrive.

### TRUE 4M
The hardcore marathon. **Zero token multipliers — `x1 REAL`**: your counter only grows by the real BPE-estimated tokens of what you actually type. Kills drop Shards, never fake tokens, and Overdrive triggers shield recharge + hull repair + plasma nova instead of +50K. Pasting is disabled, waves scale asymptotically (fun at wave 500 *and* wave 5,000), and `0 HP` offers a **RESUME CHECKPOINT** from localStorage instead of a wipe.

---

## SubQ AI Integration

Two SubQ models power the run:

| Model | Role |
|---|---|
| **`subq-snap-latest`** | Real-time judge — scores coherence & quality of your typed transmissions every few words (non-blocking, max 1 in-flight request). High coherence grants a `SNAP BOOST`; spam triggers warnings and combo penalties. |
| **`subq-savant-latest`** | End-of-run black-box verdict — reads your whole combat log and typed transmissions, returns a callsign + verdict + highlighted words rendered onto your certificate (`VERIFIED BY SUBQ SAVANT`). |

**Privacy:** your API key is stored **only in your browser's `localStorage`** and sent directly from your browser to `https://api.subq.ai/v1`. No backend, no proxy, no tracking — the game ships as a fully static site. Get a key at [console.subq.ai](https://console.subq.ai/). Without a key you can still play in `OFFLINE DEMO` mode (honest `OFFLINE FALLBACK` certificate verdict).

---

## Boss Rush

Every boss fight is capped at **≤ 2 minutes** with a visible `BOSS CLOCK`:

1. **512,000 — GPT 6.2 Sol** · 140 HP · `DODGE`
2. **1,000,000 — Opus 5.5** · 200 HP · `DODGE`, `DEFEND`
3. **4,000,000 — SubQ** · 260 HP · `DODGE`, `DEFEND`, `COUNTER`, `REFLECT`

Each cycle: ~2s intro → timed attacks (type the defense word to arm it) → ~8s exhausted free-fire window. Enrage escalates at 60s (`x1.5`), 90s (`x2.5` + faster attacks), and 112s (`CORE MELTDOWN` — permanent 4x damage), guaranteeing the boss core collapses by 120s.

> **Hidden mechanics** — there are four undocumented tricks hidden in the game. Panic Wipe, ALL CAPS overclock, emoji arsenal, and boss crits are *not* listed in the UI. Can you find them all?

---

## Local Development

Requires Node.js 20+.

```bash
npm install          # install dependencies
npm run dev          # start Vite dev server
npm run build        # production build → dist/
npm run preview      # preview the production build
```

## Testing

```bash
npm run test         # Vitest unit tests (tokenizer, SubQ client, balance math, anti-spam)
npm run test:e2e     # Playwright end-to-end tests (desktop & mobile viewports)
```

Debug jump buttons (`SOL`, `OPUS`, `SUBQ`, `OUTRO`, `CERT`) appear only with `?debug=1` in the URL, which also exposes the `window.__SUBQ_DEBUG__` test hook.

## Deployment

Pushing to `main` runs the GitHub Actions workflow in `.github/workflows/deploy.yml`: test → build → deploy to GitHub Pages at https://qrpeachkz.github.io/subq-invaders/.

---

Built for **The Contextmaxxing Competition** · `@subquadratic` · `#BuiltWithSavant` `#contest`
