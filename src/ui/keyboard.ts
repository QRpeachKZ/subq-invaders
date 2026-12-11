// Docked on-screen keyboard controller.
// Ported from docs/prototype.html: non-collapsible EN/RU/Emoji docked
// keyboard with Shift, double-tap Caps, Bksp, Lang toggle, emoji drawer,
// '.' finisher and 'SPACE / FIRE'. Height is calibrated 140–340px and
// persisted. Native mode never steals focus while a modal/setup input
// is focused.

import { EMOJI_KEYS, KBD_HEIGHT_MAX, KBD_HEIGHT_MIN } from '../game/constants';
import { getKbdHeight, setKbdHeight as persistKbdHeight } from '../game/storage';
import type { KeyboardMode, Lang } from '../game/types';

const KBD_ROWS: Record<Lang, string[][]> = {
  en: [
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
    ['SHIFT', 'z', 'x', 'c', 'v', 'b', 'n', 'm', 'BKSP'],
    ['LANG', 'EMOJI', '.', 'SPACE']
  ],
  ru: [
    ['й', 'ц', 'у', 'к', 'е', 'н', 'г', 'ш', 'щ', 'з', 'х'],
    ['ф', 'ы', 'в', 'а', 'п', 'р', 'о', 'л', 'д', 'ж', 'э'],
    ['SHIFT', 'я', 'ч', 'с', 'м', 'и', 'т', 'ь', 'б', 'ю', 'BKSP'],
    ['LANG', 'EMOJI', '.', 'SPACE']
  ]
};

const STYLE_ID = 'subq-docked-kbd-styles';
const KBD_CSS = `
.subq-docked-kbd{display:none;flex-direction:column;gap:5px;padding:8px 10px calc(8px + env(safe-area-inset-bottom));background:rgba(9,10,15,.94);border-top:1px solid rgba(255,255,255,.14);backdrop-filter:blur(10px);box-sizing:border-box;overflow:hidden;font-family:"JetBrains Mono",monospace;flex:0 0 auto}
.subq-docked-kbd.active{display:flex}
.subq-kbd-row{display:flex;gap:5px;justify-content:center;flex:1;min-height:0}
.subq-kbd-key{flex:1;max-width:64px;min-width:0;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.05);color:#F4F5F8;border-radius:6px;font:700 15px "JetBrains Mono",monospace;cursor:pointer;user-select:none;-webkit-user-select:none;touch-action:manipulation;display:flex;align-items:center;justify-content:center;padding:0 4px;transition:background .06s,border-color .06s}
.subq-kbd-key.fn{background:rgba(0,229,255,.10);border-color:rgba(0,229,255,.35);color:#00E5FF;font-size:13px}
.subq-kbd-key.space-bar{flex:2.2;max-width:none;background:rgba(255,46,147,.12);border-color:rgba(255,46,147,.4);color:#FF2E93;font-size:13px;letter-spacing:.5px}
.subq-kbd-key.pressed{background:rgba(0,229,255,.35)!important;border-color:#00E5FF!important;transform:translateY(1px)}
.subq-kbd-key.shift-on{background:rgba(255,184,0,.22);border-color:#FFB800;color:#FFB800}
.subq-kbd-key.caps-on{background:#FFB800;border-color:#FFB800;color:#090A0F}
.subq-kbd-key.emoji-btn{font-size:17px}
.subq-emoji-drawer{display:none;flex-wrap:wrap;gap:6px;justify-content:center;padding:4px 0 2px}
.subq-emoji-drawer.open{display:flex}
.subq-emoji-drawer .subq-kbd-key{max-width:52px;font-size:20px;background:rgba(255,255,255,.08)}
`;

function ensureStyles(): void {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement('style');
  el.id = STYLE_ID;
  el.textContent = KBD_CSS;
  document.head.appendChild(el);
}

export function isEditableFocused(): boolean {
  if (typeof document === 'undefined') return false;
  const ae = document.activeElement as HTMLElement | null;
  if (!ae) return false;
  return (
    ae instanceof HTMLInputElement ||
    ae instanceof HTMLTextAreaElement ||
    ae instanceof HTMLSelectElement ||
    ae.isContentEditable === true
  );
}

export interface DockedKeyboardHandlers {
  /** Current text in the game input. */
  getValue(): string;
  /** Replace the game input text. */
  setValue(value: string): void;
  /**
   * Submit the current buffer. `finish=true` for sentence finisher ('.'),
   * `finish=false` for SPACE / FIRE.
   */
  submit(text: string, finish: boolean): void;
  /** Whether key presses should be accepted (playing / prestart). */
  isActive?(): boolean;
  /** A modal/setup input is open — keyboard must not steal focus. */
  isModalOpen?(): boolean;
  /** Initial / current language. */
  getLang?(): Lang;
  /** Called after the player toggles EN<->RU. */
  onLangChange?(lang: Lang): void;
  /** Called for each printable character typed on the docked keyboard. */
  onChar?(ch: string): void;
  /** Called on backspace after the value was already updated. */
  onBackspace?(): void;
  /** Optional key-tick sound hook (receives new input length). */
  tick?(len: number): void;
  /** Called when docked/native mode toggles. */
  onModeChange?(mode: KeyboardMode): void;
  /** Called when the calibrated keyboard height changes. */
  onHeightChange?(px: number): void;
  /** Called after the docked keyboard DOM re-renders. */
  onRender?(): void;
}

export class DockedKeyboardController {
  private readonly container: HTMLElement;
  private readonly handlers: DockedKeyboardHandlers;
  private mode: KeyboardMode;
  private lang: Lang;
  private kbdShift = false;
  private kbdCaps = false;
  private lastShiftTap = 0;
  private emojiDrawerOpen = false;
  private kbdHeight: number;

  constructor(container: HTMLElement, handlers: DockedKeyboardHandlers, initialMode?: KeyboardMode) {
    this.container = container;
    this.handlers = handlers;
    this.kbdHeight = getKbdHeight();
    this.lang = handlers.getLang?.() ?? 'en';
    this.mode = initialMode ?? (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 'docked' : 'native');
    ensureStyles();
    this.container.classList.add('subq-docked-kbd');
    this.applyHeight();
    // If the controller boots straight into docked mode (touch devices),
    // setMode() would early-return — apply the active state + first render
    // here or the keyboard stays empty forever.
    if (this.mode === 'docked') {
      this.container.classList.add('active');
      this.render();
    }
  }

  getMode(): KeyboardMode {
    return this.mode;
  }

  getLang(): Lang {
    return this.lang;
  }

  getHeight(): number {
    return this.kbdHeight;
  }

  isDocketActive(): boolean {
    return this.mode === 'docked';
  }

  setMode(mode: KeyboardMode): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.container.classList.toggle('active', mode === 'docked');
    if (mode === 'docked') this.render();
    this.handlers.onModeChange?.(mode);
  }

  toggleMode(): KeyboardMode {
    this.setMode(this.mode === 'docked' ? 'native' : 'docked');
    return this.mode;
  }

  setLang(lang: Lang): void {
    if (lang !== 'en' && lang !== 'ru') return;
    this.lang = lang;
    this.handlers.onLangChange?.(lang);
    if (this.mode === 'docked') this.render();
  }

  setHeight(px: number): void {
    this.kbdHeight = Math.max(KBD_HEIGHT_MIN, Math.min(KBD_HEIGHT_MAX, Math.round(px)));
    persistKbdHeight(this.kbdHeight);
    this.applyHeight();
    this.handlers.onHeightChange?.(this.kbdHeight);
  }

  private applyHeight(): void {
    this.container.style.height = `${this.kbdHeight}px`;
  }

  /**
   * Focus the game input in native mode — ONLY while playing/prestart and
   * never when a modal or setup input owns focus.
   */
  focusGameInput(input: HTMLInputElement | null): void {
    if (!input) return;
    if (this.mode !== 'native') return;
    if (!this.isActive()) return;
    if (this.handlers.isModalOpen?.()) return;
    const ae = document.activeElement as HTMLElement | null;
    if (ae && ae !== input && isEditableFocused()) return;
    input.focus({ preventScroll: true });
  }

  private isActive(): boolean {
    return this.handlers.isActive?.() ?? true;
  }

  render(): void {
    this.container.innerHTML = '';

    // Emoji drawer
    const drawer = document.createElement('div');
    drawer.className = `subq-emoji-drawer${this.emojiDrawerOpen ? ' open' : ''}`;
    for (const em of EMOJI_KEYS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'subq-kbd-key';
      btn.textContent = em;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        btn.classList.add('pressed');
        setTimeout(() => btn.classList.remove('pressed'), 80);
        this.handlers.onChar?.(em);
        if (this.isActive()) this.handlers.submit(em, false);
      });
      drawer.appendChild(btn);
    }
    this.container.appendChild(drawer);

    const rows = KBD_ROWS[this.lang] ?? KBD_ROWS.en;
    for (const row of rows) {
      const rowEl = document.createElement('div');
      rowEl.className = 'subq-kbd-row';
      for (const code of row) {
        rowEl.appendChild(this.makeKey(code));
      }
      this.container.appendChild(rowEl);
    }
    this.handlers.onRender?.();
  }

  private makeKey(code: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'subq-kbd-key';

    if (code === 'SHIFT') {
      btn.classList.add('fn');
      if (this.kbdCaps) btn.classList.add('caps-on');
      else if (this.kbdShift) btn.classList.add('shift-on');
      btn.textContent = this.kbdCaps ? '⇪' : '⇧';
    } else if (code === 'BKSP') {
      btn.classList.add('fn');
      btn.textContent = '⌫';
    } else if (code === 'LANG') {
      btn.classList.add('fn', 'shift-on');
      btn.textContent = this.lang === 'en' ? 'RU' : 'EN';
    } else if (code === 'EMOJI') {
      btn.classList.add('fn', 'emoji-btn');
      if (this.emojiDrawerOpen) btn.classList.add('shift-on');
      btn.textContent = '⚡';
    } else if (code === 'SPACE') {
      btn.classList.add('space-bar');
      btn.textContent = 'SPACE / FIRE';
    } else if (code === '.') {
      btn.classList.add('fn');
      btn.textContent = '.';
    } else {
      btn.textContent = this.kbdShift || this.kbdCaps ? code.toUpperCase() : code;
    }

    btn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      btn.classList.add('pressed');
      setTimeout(() => btn.classList.remove('pressed'), 80);
      this.handleKey(code);
    });
    return btn;
  }

  private handleKey(code: string): void {
    if (!this.isActive()) return;

    if (code === 'LANG') {
      this.setLang(this.lang === 'en' ? 'ru' : 'en');
      return;
    }
    if (code === 'EMOJI') {
      this.emojiDrawerOpen = !this.emojiDrawerOpen;
      this.render();
      return;
    }
    if (code === 'SHIFT') {
      const now = performance.now();
      if (now - this.lastShiftTap < 320) {
        this.kbdCaps = !this.kbdCaps;
        this.kbdShift = this.kbdCaps;
      } else if (this.kbdCaps) {
        this.kbdCaps = false;
        this.kbdShift = false;
      } else {
        this.kbdShift = !this.kbdShift;
      }
      this.lastShiftTap = now;
      this.render();
      return;
    }
    if (code === 'BKSP') {
      const v = this.handlers.getValue();
      this.handlers.setValue(v.slice(0, -1));
      this.handlers.onBackspace?.();
      return;
    }
    if (code === '.') {
      this.handlers.submit(this.handlers.getValue(), true);
      return;
    }
    if (code === 'SPACE') {
      const val = this.handlers.getValue().trim();
      if (val) this.handlers.submit(val, false);
      return;
    }

    const ch = this.kbdShift || this.kbdCaps ? code.toUpperCase() : code;
    this.handlers.setValue(this.handlers.getValue() + ch);
    this.handlers.onChar?.(ch);
    this.handlers.tick?.(this.handlers.getValue().length);
    if (this.kbdShift && !this.kbdCaps) {
      this.kbdShift = false;
      this.render();
    }
  }

  destroy(): void {
    this.container.innerHTML = '';
    this.container.classList.remove('subq-docked-kbd', 'active');
    this.container.removeAttribute('style');
  }
}

export function createDockedKeyboard(
  container: HTMLElement,
  handlers: DockedKeyboardHandlers,
  initialMode?: KeyboardMode
): DockedKeyboardController {
  return new DockedKeyboardController(container, handlers, initialMode);
}
