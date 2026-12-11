# SUBQ // INVADERS (CONTEXTMAXX 4M) — Production Engineering Spec

## Overview
Build a production-ready, public-facing web game **SubQ // INVADERS (CONTEXTMAXX 4M)** based on `docs/GDD.md` and `docs/prototype.html`, ready to deploy as a static site on GitHub Pages (`https://qrpeachkz.github.io/subq-invaders/`).

## Tech Stack
- **Vite + TypeScript** (strict mode, clean modular architecture under `src/`).
- `vite.config.ts` MUST set `base: './'` so all assets resolve correctly under `/subq-invaders/` on GitHub Pages and locally.
- **Vitest** for unit tests (tokenizer, SubQ API client, balance math, anti-spam/anti-paste).
- **Playwright (`@playwright/test`)** for full end-to-end browser verification (desktop & mobile viewports).
- Zero backend required: `https://api.subq.ai/v1` supports browser CORS (`Access-Control-Allow-Origin: *`).

## Critical Prototype Bugs to Fix
1. **Invisible Enemies & Bosses Bug**: In `docs/prototype.html`, `drawVoxelInvader` and `drawActiveBoss` were defined but NEVER CALLED inside `render()`! Both MUST be rendered cleanly in `render()` at 60fps.
2. **Focus Stealing on Modals**: Native-mode focus lock MUST ONLY apply when `state.mode === 'playing'` and NO setup/settings modal is open, so users can freely type their nickname and SubQ API key.
3. **Bolt Retargeting**: If a homing bolt's target dies in flight, retarget to another live regular invader or dissipate cleanly.
4. **Modern Clipboard**: Use `navigator.clipboard.writeText` with fallback.
5. **Clean Public HUD**: Hide debug jump buttons (`512K SOL`, `1M OPUS`, `4M SUBQ`, `OUTRO`, `CERT`) by default in production! Expose them ONLY when `?debug=1` is in the URL (and expose a structured `window.__SUBQ_DEBUG__` hook for E2E tests).
6. **Gibberish / Fast Typist False Positives**: Don't falsely penalize fast legitimate typists (>100 WPM) or a single repeated common word; require 3+ consecutive identical words for repetition spam.

## Feature Requirements

### 1. Pre-Start Hangar: Nickname + SubQ API Key + Mode Selector
Before launching a mission, the user configures:
- **Pilot Nickname**:
  - 2–12 characters (`[A-Za-z0-9_-]`), uppercase display, persisted in `localStorage`.
  - Shown in HUD, leaderboard, and pre-filled on the final callsign & certificate screen.
  - Validation message if empty/too short.
- **SubQ API Key** (for `subq-snap-latest` + `subq-savant-latest`):
  - Password input with show/hide toggle, clear button, link to `https://console.subq.ai/`.
  - Stored locally in `localStorage` only, sent directly to `https://api.subq.ai/v1` (with clear privacy note).
  - **`VERIFY KEY`** button calling `GET https://api.subq.ai/v1/models` with `Authorization: Bearer <key>`:
    - Displays live status pills for `subq-snap-latest` and `subq-savant-latest` (`READY`, `403 EARLY ACCESS`, `401 INVALID`, `OFFLINE/DEMO`).
  - Users without a key can still click **"DEMO / OFFLINE"** or launch without a key — the game runs with an honest `OFFLINE DEMO` indicator (local heuristics + local certificate verdict fallback). With a valid key, it runs in **`SUBQ LIVE`** mode.
  - A **`PILOT / KEY`** button in the top HUD lets players reopen settings/key status anytime (pauses game while open).
- **Game Mode Selector**: **`LITE MODE`** | **`TRUE 4M`**:
  - Two distinct, clear mode cards with rules summary.
  - **Type-to-Start** (`НАЧАТЬ` / `START` + Space/./Enter) AND a clickable **`LAUNCH MISSION`** button (works on both desktop and mobile once nickname is filled).
  - Preserve mobile docked keyboard height calibration (`140px–340px`).

### 2. Real SubQ API Integration (`src/subq/client.ts`)
Base URL: `https://api.subq.ai/v1` (overridable via `window.__SUBQ_API_BASE__` for testing).

- **Key Check**: `GET /v1/models` (`Authorization: Bearer <key>`).
  - Returns `{ object: "list", data: [{ id: "subq-savant-1.4", ... }, { id: "subq-snap-1.3", ... }] }`.
- **SubQ Snap (`subq-snap-latest`) — Real-time Semantic Judge**:
  - Endpoint: `POST /v1/systemone`
  - Payload:
    ```json
    {
      "model": "subq-snap-latest",
      "state": "<recent player words / sentence window>",
      "questions": {
        "coherent": {
          "type": "noul",
          "instructions": "Is this typed text genuine meaningful English or Russian words/phrases rather than keyboard mash, spam, or repetitive filler?",
          "criteria": {
            "true": "Real meaningful words or coherent phrases in English or Russian",
            "false": "Keyboard mash, random characters, repetitive spam, or gibberish"
          }
        },
        "quality": {
          "type": "score",
          "instructions": "Rate the expressiveness and coherence of the pilot's typed transmission.",
          "criteria": [
            "Spam or nonsense",
            "Simple isolated words",
            "Coherent connected phrases",
            "Creative expressive prose"
          ]
        }
      }
    }
    ```
  - Response: `{ model, answers: { coherent: { type: "noul", noul: 0..1 }, quality: { type: "score", score: 0..3, ... } }, usage: { input_tokens, output_tokens: 0 } }`.
  - **Non-blocking execution**: debounced/batched every ~3 words or >= 1.8s (or immediately on sentence finisher `.`), max 1 concurrent in-flight request. Never stalls 60fps canvas or shooting!
  - Effects:
    - Live HUD status pill: `SNAP LIVE · 92%` (or `SNAP BUSY`, `SNAP OFFLINE`).
    - High coherence (`noul >= 0.72` and `quality.score >= 1.8`): `+combo` boost & `SNAP BOOST` (+15% next volley damage).
    - Low coherence (`noul < 0.35`): `SNAP SPAM WARNING` & soft combo penalty.
    - Track total Snap requests & `input_tokens` used.
    - Graceful backoff on 429/503/529; stop calling on 401/402/403 with clear HUD notice.
- **SubQ Savant (`subq-savant-latest`) — Final Black-Box Verdict**:
  - Endpoint: `POST /v1/chat/completions`
  - Model: `"subq-savant-latest"`
  - **Strict SubQ Savant API Rules**:
    - Do NOT send `temperature` (or send `1` — any other value returns 400).
    - Send `reasoning_effort: "low"` (cannot send `"none"`).
    - Omit `max_tokens` (or set >= 16000) because reasoning tokens count toward `max_tokens` and small values cause `content: null`.
    - Read answer ONLY from `choices[0].message.content` (ignore `message.reasoning`).
  - Input: Pilot's combat black box (mode, nickname, run stats, boss splits, combat log + all/sampled real typed transmissions in EN/RU). Ask Savant to return strict JSON:
    `{ "callsign": "UP TO 16 CHARS UPPERCASE", "verdict": "1-2 punchy sentences citing real player words in the player's language", "highlighted_words": ["w1", "w2"] }`.
  - Parse defensively (strip markdown code fences if present; fallback cleanly if non-JSON or on 401/403/network error).
  - Show real Savant badge & token usage on the 1200×675 PNG Certificate (`VERIFIED BY SUBQ SAVANT` vs `OFFLINE FALLBACK`).

### 3. Two Distinct Game Modes: `LITE MODE` vs `TRUE 4M`

#### `LITE MODE` (Arcade 3–4 Min Speedrun)
- DMC style rank multipliers apply to token progress: `D (x1) → C (x3) → B (x10) → A (x30) → S (x100) → SS (x300) → SSS (x1000)`.
- Target: `4,000,000` context tokens in 3–4 minutes.
- Boss milestones: `512,000` (GPT 6.2 Sol), `1,000,000` (Opus 5.5), `4,000,000` (SubQ).
- Auto-upgrades cycle: Repair → Drone → Railgun → Energy Shield → +50K Overdrive.

#### `TRUE 4M` (Hardcore Real-Token Marathon — Zero Multipliers)
- **NO TOKEN MULTIPLIERS (`x1 REAL`)**:
  - The token counter increments ONLY by the **real BPE-estimated token count** of what the player actually types (`countRealTokens(word)`).
  - DMC rank (`D..SSS`) still drives Synthwave OST layers/BPM, visual flair, and weapon damage/speed, and clearly displays `REAL x1` instead of `x1000` on the rank widget!
  - Killing invaders yields **Shards (`◆`)** and style points, NEVER bonus virtual tokens.
  - Auto-Overdrive (after maxing drones/rail/shield) triggers **Shield Recharge + Hull Repair + Plasma Nova Wave Clear**, NEVER `+50K` fake tokens!
- **Anti-Paste Enforcement**:
  - Block `paste` events in `TRUE 4M` and detect sudden multi-character clipboard/bulk dumps (`delta > 4` chars in a single input event not from IME composition) with a clear toast: `TRUE 4M: TYPE IT LIVE — PASTE DISABLED`.
- **Marathon Wave Balance**:
  - Wave speed MUST have an asymptotic cap (`base = 16 + 18 * (1 - Math.exp(-wave / 12))`) so wave 500 or wave 5,000 stays fun, tense, and fair instead of breaking physics.
  - Softer row descent step (`0.028 * height`) and generous shard drops for steady repairs/shields.
  - **Persistent Auto-Save Checkpoints** (`localStorage` key `subq_invaders_true4m_save_v1`): saves `realTokens`, `runTime`, `wave`, `bossesDefeated`, `drones`, `railLevel`, `energyShield`, `shards`, `typedWordsSample`, `wordCount`, `nickname`.
  - On `0 HP` in `TRUE 4M`: offer **`RESUME CHECKPOINT`** (keeps real tokens & defeated bosses, restores 3 HP, resets combo) OR **`HARD RESET`**.
  - HUD shows exact token counter + 4-decimal percentage (`0.0025%`) + live WPM / tokens-per-minute so progress feels tangible on every single word!

### 4. Boss Fight Balance (STRICT <= 2 MINUTES / 120 SECONDS EACH)
All three bosses (in BOTH `LITE MODE` and `TRUE 4M`):
1. **512,000 — GPT 6.2 Sol** (`140 HP`, defenses: `dodge`)
2. **1,000,000 — Opus 5.5** (`200 HP`, defenses: `dodge`, `defend`)
3. **4,000,000 — SubQ** (`260 HP`, defenses: `dodge`, `defend`, `counter`, `reflect`)

**Strict <= 120s Pacing Mechanics**:
- Visible **`BOSS CLOCK 00:00 / 02:00`** rendered on the boss HUD.
- Intro animation: `2.0s`.
- Attack phase: 3 attacks per cycle, timer `3.0s` (touch `3.6s`). When player successfully types the defense word early (`armedDefense`), accelerate remaining attack countdown by `2.6x` (capped down to `0.65s` remaining) so defense triggers snappily without dead waiting!
- Exhausted phase: `8.0s` free-fire window. Base damage scales cleanly with word length + railgun + ALL CAPS (`1.3x`) + Secret FX crit (`2.6x`). Counter/Reflect beam deals `45` instant damage!
- **Escalating Enrage / Overdrive Ceiling** so NO fight ever exceeds 120s:
  - At `60s`: `OVERDRIVE x1.5 DMG`
  - At `90s`: `OVERLOAD x2.5 DMG` + 2 attacks per cycle instead of 3
  - At `112s`: `CORE MELTDOWN` — boss stays permanently exhausted taking `4x` damage, and at `120.0s` boss core destabilizes and triggers final collapse (`hp = 0`) if still alive, guaranteeing `bossElapsed <= 120s`!
- Boss death animation: `2.0s` (with HTTP 413 burst for Sol & Opus, and Warp Outro after SubQ).

### 5. Audio, Visuals, Mobile & Shareable Certificate
- Keep all visual/audio excellence from `docs/prototype.html`:
  - Obsidian & Paper themes, architectural grid, Inter + JetBrains Mono fonts.
  - 2.5D orthographic voxel sprites, evolving 5-stage SubQ Prism ship, orbital drones, curving Bezier bolts, elemental word shields (`SHOCK`, `FIRE`, `ICE`, `BEAM`, `VORTEX` in EN/RU), hidden mechanics (Panic Wipe, ALL CAPS, Emoji Arsenal, Boss Crits).
  - 7-layer Web Audio Synthwave OST + Warp Outro engine soundscape.
  - Zero-clip `visualViewport` + `ResizeObserver` mobile layout + non-collapsible Docked / Native keyboard toggle + keyboard height slider.
  - Arcade Callsign & PC/Mobile Leaderboard (mode-tagged `LITE` / `TRUE 4M`) + **1200×675 PNG Flight Recorder Certificate** + Copy X Post (`@subquadratic #BuiltWithSavant #contest`) + Crash PNG on Game Over.

## Debug / E2E Test Hooks
- When `?debug=1` is present in URL, show compact debug pills (`SOL`, `OPUS`, `SUBQ`, `OUTRO`, `CERT`, `+500K`).
- Always attach a safe read/test handle `window.__SUBQ_DEBUG__` with methods:
  - `getState()` (read-only snapshot: mode, gameMode, tokens, realTokens, hp, wave, invadersCount, boss, snapStats, savantResult, nickname, hasKey)
  - `jumpToBoss(id: 'sol' | 'opus' | 'subq')`
  - `setTokens(n: number)`
  - `triggerOutro()`
  - `triggerVictory()`
  - `triggerGameOver()`
  - `fastForwardBossTimer(sec: number)` (for testing 2-minute ceiling quickly in E2E)
  - `getCanvasStats()` (width, height, renderedInvaders, renderedBoss)
