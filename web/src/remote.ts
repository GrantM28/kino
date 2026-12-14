/**
 * TV mode: Kino driven by a remote control.
 *
 * On a TV browser (Android TV, Fire TV, Samsung Tizen, LG webOS…), or when
 * turned on in Settings › Appearance for this device, the arrow keys move
 * focus to the nearest control in that direction, OK (Enter) presses it,
 * and the remote's Back key closes what's open or goes back a page. The
 * `tv` class on <html> makes the focused item stand out from across a room.
 *
 * The video player keeps its own keys: with its controls hidden, left and
 * right seek; once they show, the arrows move between them.
 */

export type TvSetting = 'auto' | 'on' | 'off';

const STORAGE_KEY = 'kino-tv-mode';
const TV_AGENTS = /KinoTV|Android TV|GoogleTV|\bAFT[A-Z]|SMART-TV|SmartTV|Tizen|Web0S|webOS|NetCast|BRAVIA|HbbTV|CrKey|Roku|PlayStation|Xbox|VIDAA|Viera/i;

/** Remote "Back" keys: browsers, LG webOS (461) and Samsung Tizen (10009). */
const BACK_KEYS = new Set(['GoBack', 'BrowserBack', 'XF86Back']);
const BACK_CODES = new Set([461, 10009]);

export function isTvBrowser(agent = navigator.userAgent): boolean {
  return TV_AGENTS.test(agent);
}

export function tvSetting(): TvSetting {
  const stored = localStorage.getItem(STORAGE_KEY);
  return stored === 'on' || stored === 'off' ? stored : 'auto';
}

export function tvMode(): boolean {
  const setting = tvSetting();
  return setting === 'on' || (setting === 'auto' && isTvBrowser());
}

export function setTvSetting(setting: TvSetting): void {
  if (setting === 'auto') localStorage.removeItem(STORAGE_KEY);
  else localStorage.setItem(STORAGE_KEY, setting);
  document.documentElement.classList.toggle('tv', tvMode());
}

export function isBackKey(event: KeyboardEvent): boolean {
  return BACK_KEYS.has(event.key) || BACK_CODES.has(event.keyCode);
}

// ---- Choosing where focus goes --------------------------------------------------------

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * How far `to` is from `from` going in `direction`, or null when it isn't
 * that way. Distance along the direction counts once; being off to the side
 * counts three times, so a card straight below wins over a nearer one
 * diagonally below. Boxes that overlap sideways are not off to the side.
 */
export function score(from: Box, to: Box, direction: Direction): number | null {
  const horizontal = direction === 'left' || direction === 'right';
  // How far it lies in the direction, edge to edge (a little overlap is allowed for touching boxes).
  const ahead = direction === 'right' ? to.left - from.right : direction === 'left' ? from.left - to.right : direction === 'down' ? to.top - from.bottom : from.top - to.bottom;
  const centerAhead = direction === 'right' ? (to.left + to.right) / 2 - (from.left + from.right) / 2
    : direction === 'left' ? (from.left + from.right) / 2 - (to.left + to.right) / 2
      : direction === 'down' ? (to.top + to.bottom) / 2 - (from.top + from.bottom) / 2
        : (from.top + from.bottom) / 2 - (to.top + to.bottom) / 2;
  if (centerAhead <= 0 || ahead < -8) return null;
  const [fromStart, fromEnd, toStart, toEnd] = horizontal ? [from.top, from.bottom, to.top, to.bottom] : [from.left, from.right, to.left, to.right];
  const aside = toEnd < fromStart ? fromStart - toEnd : toStart > fromEnd ? toStart - fromEnd : 0;
  return Math.max(0, ahead) + aside * 3;
}

/** The candidate to move to, by {@link score}; null at an edge. */
export function nearest<T>(from: Box, candidates: { box: Box; value: T }[], direction: Direction): T | null {
  let best: { value: T; score: number } | null = null;
  for (const candidate of candidates) {
    const value = score(from, candidate.box, direction);
    if (value !== null && (!best || value < best.score)) best = { value: candidate.value, score: value };
  }
  return best?.value ?? null;
}

// ---- The page ------------------------------------------------------------------------------

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/** Where focus may go: inside an open dialog or menu if there is one, else the whole page. */
function scope(): ParentNode {
  const dialogs = document.querySelectorAll('[role="dialog"], .modal, .popover, [role="menu"]');
  return dialogs.length ? dialogs[dialogs.length - 1]! : document;
}

function visible(element: HTMLElement): boolean {
  if (element.closest('[inert], [aria-hidden="true"]')) return false;
  const rect = element.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  const style = getComputedStyle(element);
  return style.visibility !== 'hidden' && Number(style.opacity) > 0.05;
}

function candidates(): HTMLElement[] {
  return [...scope().querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
}

/**
 * Keys the focused element uses itself: a text box keeps left and right for
 * its caret until the caret is at that end, and a scrolling description keeps
 * up and down until it has scrolled to that end.
 */
function keepsKey(element: Element | null, direction: Direction): boolean {
  // A text box not yet opened with OK is just a stop on the way: the arrows move on.
  if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) && 'tvHeld' in element.dataset) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLElement && element.classList.contains('overview-scrolls')) {
    if (direction === 'down') return element.scrollTop + element.clientHeight < element.scrollHeight - 2;
    if (direction === 'up') return element.scrollTop > 2;
    return false;
  }
  if (element instanceof HTMLSelectElement) return direction === 'up' || direction === 'down';
  if (!(element instanceof HTMLInputElement)) return false;
  if (element.type === 'range') return direction === 'left' || direction === 'right';
  if (['checkbox', 'radio', 'button', 'submit', 'color'].includes(element.type)) return false;
  if (direction === 'up' || direction === 'down') return false;
  const caret = element.selectionStart;
  if (caret === null || element.selectionEnd !== caret) return true;
  return direction === 'left' ? caret > 0 : caret < element.value.length;
}

function focus(element: HTMLElement): void {
  element.focus({ preventScroll: true });
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches && document.documentElement.dataset.motion !== 'reduce';
  element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: smooth ? 'smooth' : 'auto' });
  // Leave room above for the fixed navigation bar.
  const nav = document.querySelector('.nav')?.getBoundingClientRect().bottom ?? 0;
  const top = element.getBoundingClientRect().top;
  if (top < nav + 8 && !element.closest('.nav')) window.scrollBy({ top: top - nav - 24, behavior: smooth ? 'smooth' : 'auto' });
}

/** The first thing to focus on a page: its main button (Play, Listen, Watch), else the main content's first control, else anything. */
function first(): HTMLElement | null {
  const all = candidates();
  const inMain = all.filter(element => element.closest('main') && element.getBoundingClientRect().bottom > 0);
  return inMain.find(element => element.classList.contains('primary')) ?? inMain[0] ?? all[0] ?? null;
}

const ARROWS: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };

const OVERLAY = '[role="dialog"], .modal, .popover, [role="menu"]';

/**
 * The last control focused outside any menu or dialog. When a menu or dialog
 * closes, focus goes back there, so a remote never loses its place.
 */
let lastOutside: HTMLElement | null = null;

function rememberFocus(event: FocusEvent): void {
  if (event.target instanceof HTMLElement && event.target !== document.body && !event.target.closest(OVERLAY)) lastOutside = event.target;
}

/** Where focus goes when it has been lost: back to {@link lastOutside} when that is still there, else the page's first control. */
function regain(): HTMLElement | null {
  const back = lastOutside && lastOutside.isConnected && visible(lastOutside) && scope().contains(lastOutside) ? lastOutside : null;
  return back ?? first();
}

/** Moves focus in a direction; false when nothing lies that way. */
export function move(direction: Direction): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active || active === document.body || !visible(active) || !scope().contains(active)) {
    const start = regain();
    if (start) focus(start);
    return !!start;
  }
  const from = active.getBoundingClientRect();
  const target = nearest(from, candidates().filter(element => element !== active && !element.contains(active)).map(element => ({ box: element.getBoundingClientRect(), value: element })), direction);
  if (target) focus(target);
  return !!target;
}

/**
 * What Back does: closes whatever is open (a dialog, a menu, the player), else
 * goes back a page, else goes Home. False on Home with nothing open, where the
 * TV app closes instead.
 */
export function goBack(): boolean {
  const active = document.activeElement;
  const target = active && active !== document.body ? active : document;
  const open = document.querySelector('[role="dialog"], .modal, .popover, [role="menu"], [aria-expanded="true"]');
  if (open || document.querySelector('.player')) {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    // Once it has closed, focus returns to what opened it.
    window.setTimeout(() => {
      const now = document.activeElement;
      if (!now || now === document.body || !now.isConnected) {
        const back = regain();
        if (back) focus(back);
      }
    }, 50);
    return true;
  }
  if (location.pathname === '/') return false;
  // A page opened directly has nothing to go back to: Home is the way out.
  if (history.length > 1) history.back();
  else {
    history.replaceState(null, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  }
  return true;
}

function onKey(event: KeyboardEvent): void {
  if (!tvMode() || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const active = document.activeElement;
  const player = document.querySelector('.player');

  if (isBackKey(event) || (event.key === 'Backspace' && !(active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement))) {
    event.preventDefault();
    goBack();
    return;
  }

  const direction = ARROWS[event.key];
  if (!direction) return;
  // The player handles its own keys until its controls are showing and one has focus.
  if (player && (!player.classList.contains('show-controls') || !active || active === document.body || active.tagName === 'VIDEO' || !player.contains(active))) return;
  if (keepsKey(active, direction)) return;
  if (move(direction) || !player) event.preventDefault();
}

/**
 * After a page change, focuses the page's first control once it has
 * rendered, so OK works straight away. Does nothing outside TV mode or when
 * something already has focus.
 */
export function focusPageSoon(): void {
  if (!tvMode()) return;
  let tries = 0;
  const attempt = () => {
    const active = document.activeElement;
    if (active && active !== document.body && document.contains(active)) return;
    const start = first();
    if (start && start.closest('main')) focus(start);
    else if (++tries < 20) window.setTimeout(attempt, 150);
  };
  window.setTimeout(attempt, 100);
}

/** When a menu or dialog opens without taking focus, its first control takes it, so the remote works in it at once. */
function focusOpened(): void {
  if (!tvMode()) return;
  const overlays = document.querySelectorAll<HTMLElement>(OVERLAY);
  const top = overlays[overlays.length - 1];
  if (!top || top.contains(document.activeElement)) return;
  const inside = [...top.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
  const start = inside.find(element => element.classList.contains('primary')) ?? inside[0];
  if (start) focus(start);
}

/** The Kino app for Android TV, when this page runs inside it: see apps/android-tv. */
interface TvApp {
  keepAwake(awake: boolean): void;
  changeServer(): void;
  server(): string;
  version(): string;
}

export function tvApp(): TvApp | null {
  return (window as unknown as { KinoTV?: TvApp }).KinoTV ?? null;
}

/** In the TV app, the screen stays on while a video or song plays and may dim again once it stops. */
function keepAwakeWhilePlaying(): void {
  const app = tvApp();
  if (!app) return;
  let awake = false;
  const update = () => {
    const playing = [...document.querySelectorAll<HTMLMediaElement>('video, audio')].some(media => !media.paused && !media.ended);
    if (playing !== awake) {
      awake = playing;
      app.keepAwake(playing);
    }
  };
  for (const type of ['playing', 'pause', 'ended', 'emptied']) document.addEventListener(type, update, true);
}

/** Turns TV mode on when it applies and starts listening for the remote. */
/** Input types a remote can't type into; landing on these opens no keyboard anyway. */
const NOT_TYPED = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'file', 'image']);

function typedField(element: EventTarget | null): element is HTMLInputElement | HTMLTextAreaElement {
  return (element instanceof HTMLInputElement && !NOT_TYPED.has(element.type)) || element instanceof HTMLTextAreaElement;
}

/**
 * On a TV, an on-screen keyboard covers half the screen. So a text box that gets
 * focus by itself (on page load, or moving onto it with the arrows) is held
 * read-only, which keeps the keyboard closed; OK on it lets it take typing and
 * opens the keyboard.
 */
/** True while OK is opening a text box, so the focus that opens the keyboard isn't held again. */
let opening = false;

function holdKeyboard(event: FocusEvent): void {
  const field = event.target;
  if (opening || !tvMode() || !typedField(field) || field.readOnly) return;
  field.readOnly = true;
  field.dataset.tvHeld = '';
  field.addEventListener('blur', () => releaseField(field), { once: true });
}

function releaseField(field: HTMLInputElement | HTMLTextAreaElement): void {
  if (!('tvHeld' in field.dataset)) return;
  delete field.dataset.tvHeld;
  field.readOnly = false;
}

/** OK on a held text box: let it take typing, and focus it again so the keyboard opens. */
function openKeyboard(event: KeyboardEvent): void {
  const field = event.target;
  if (event.key !== 'Enter' || !typedField(field) || !('tvHeld' in field.dataset)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  releaseField(field);
  opening = true;
  try {
    field.blur();
    field.focus();
  } finally {
    opening = false;
  }
}

export function setUpRemote(): void {
  // The TV app hands its Back button to the page first; false means leave the app.
  (window as unknown as { kinoBack?: () => boolean }).kinoBack = goBack;
  keepAwakeWhilePlaying();
  document.documentElement.classList.toggle('tv', tvMode());
  // Capture, so this runs before the page's own handlers and they can see it was used.
  window.addEventListener('keydown', openKeyboard, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('focusin', rememberFocus, true);
  window.addEventListener('focusin', holdKeyboard, true);
  let pending = 0;
  new MutationObserver(() => {
    if (!tvMode() || pending) return;
    pending = window.setTimeout(() => {
      pending = 0;
      focusOpened();
    }, 60);
  }).observe(document.body, { childList: true, subtree: true });
}
