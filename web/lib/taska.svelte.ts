import { tick } from 'svelte';
import type { Changed, Home, Session, Task } from '../../shared/api.ts';
import { leftText } from '../../shared/time.ts';
import { Failure, get, newId, post } from './api.ts';

export type Win =
  | { kind: 'task' | 'earlier' | 'history' | 'edit'; id: string }
  | { kind: 'group'; id: string }
  | { kind: 'add' | 'settings' | 'messages' | 'connection' | 'backups' | 'account' | 'password' | 'more' | 'trash' | 'import' | 'time-zone' };

type Failed = { name: string; work: () => Promise<unknown> };
type Toast = { text: string; action?: { label: string; run: () => void } };
type Step = { text: string; ticket: string; taskId: string | null };

/** The day it is here, as a number. Like on the server, it ends at 03:00. */
const dayHere = () => {
  const now = new Date(Date.now() - 3 * 3_600_000);
  return Math.round(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
};
const remembered = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const remember = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* private window */ } };

/** Everything the screens share. */
class Taska {
  stage = $state<Session['stage'] | 'loading' | 'unreachable'>('loading');
  home = $state.raw<Home | null>(null);
  view = $state<'time' | 'group'>(remembered('taska-view') === 'group' ? 'group' : 'time');
  rows = $state(remembered('taska-rows') === 'yes');
  windows = $state.raw<Win[]>([]);
  toast = $state.raw<Toast | null>(null);
  /** Read out by a screen reader. */
  spoken = $state('');
  /** Set when refreshing fails: the time of what is on screen. */
  oldSince = $state<string | null>(null);
  /** Cards that were just done keep their place for a moment, so you see the bar refill. */
  held = $state.raw(new Map<string, Task>());
  busy = $state.raw(new Set<string>());
  /** True for a moment when a window closed or cards moved, so a press doesn't land on something that wasn't there yet. */
  resting = $state(false);
  /** True while a finger or mouse button is down. Nothing moves then. */
  pressing = false;
  /** Set by a form as soon as you type something. */
  typed = $state(false);
  /** Set when closing would throw away what you typed: what to do if that's fine. */
  leaving = $state.raw<(() => void) | null>(null);
  /** Why the sign-in page appeared by itself. */
  reason = $state('');

  #steps: Step[] = [];
  #failed: Failed[] = [];
  #undoing = false;
  #lastUndo = -Infinity;
  /** The steps back that the browser still has to make. */
  #travels: number[] = [];
  #travelTimer = 0;
  /** What to open once the browser has gone back. */
  #waiting: Win[] | null = null;
  #toastTimer = 0;
  #holdTimer = 0;
  #restTimer = 0;
  #seen = new Date();
  #latest = 0;
  /** Where the focus was before the first window opened. */
  #from: Element | null = null;

  task = (id: string): Task | undefined => this.home?.tasks.find((task) => task.id === id);

  /* ---- starting and staying up to date ---- */

  async start(): Promise<void> {
    history.scrollRestoration = 'manual';
    // Left over from a reload while a window was open.
    if (history.state?.depth) history.replaceState(null, '');
    try {
      this.reason = '';
      const { stage } = await get<Session>('/api/session');
      if (stage === 'ready') this.#show(await get<Home>('/api/home'));
      this.stage = stage;
    } catch {
      this.stage = 'unreachable';
    }
  }

  async refresh(): Promise<void> {
    if (this.stage !== 'ready' || this.pressing || this.busy.size || this.held.size) return;
    const asked = ++this.#latest;
    try {
      const home = await get<Home>('/api/home');
      // Something changed while this was on its way, so it may be older than what is on screen.
      if (asked !== this.#latest || this.pressing || this.busy.size || this.held.size) return;
      if (this.home && home.version !== this.home.version && !this.windows.length) return location.reload();
      if (JSON.stringify(home) !== JSON.stringify(this.home)) await glide(() => this.#show(home));
      else this.#show(home);
    } catch (error) {
      if (!this.signedOut(error) && (error as Failure).kind === 'offline') {
        this.oldSince = this.#seen.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      }
    }
  }

  #show(home: Home): void {
    this.#latest++;
    this.home = home;
    this.oldSince = null;
    this.#seen = new Date();
  }

  signedOut(error: unknown): boolean {
    if (!(error instanceof Failure) || error.kind !== 'signed-out') return false;
    if (this.stage === 'sign-in') return true;
    this.#leaveWindows();
    this.#failed = [];
    this.hush();
    this.home = null;
    this.reason = 'This device was signed out. Sign in to go on.';
    this.stage = 'sign-in';
    return true;
  }

  /* ---- changing something ---- */

  /** Sends a change, shows the result and offers Undo. Throws when it was not saved. */
  async change(path: string, body: unknown, say: (changed: Changed) => string | null, focus?: (changed: Changed) => HTMLElement | null | undefined): Promise<Changed> {
    try {
      const changed = await post<Changed>(path, body);
      await glide(() => this.#show(changed.home), () => focus?.(changed));
      const text = say(changed);
      if (text && changed.undo) {
        this.#steps.push({ text, ticket: changed.undo, taskId: changed.taskId });
        this.#offerUndo();
      } else if (text) this.note(text);
      return changed;
    } catch (error) {
      this.signedOut(error);
      throw error;
    }
  }

  /** For buttons without a form. What fails is kept, so you can try all of it again. The same id makes sure it never counts twice. */
  async attempt(name: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (error.kind === 'signed-out') return;
      if (error.kind === 'offline') {
        this.#failed.push({ name, work });
        this.#offerRetry();
      } else {
        this.note(`${name}: not saved. ${error.message}`);
        void this.refresh();
      }
    }
  }

  /** Whether something still has to be tried again. */
  get unsaved(): boolean {
    return this.#failed.length > 0;
  }

  #offerRetry(): void {
    const names = [...new Set(this.#failed.map(({ name }) => name))];
    this.#showToast({
      text: `Not saved: ${names.join(', ')}. There is no connection with Taska.`,
      action: {
        label: 'Try again',
        run: async () => {
          const again = this.#failed.splice(0);
          this.toast = null;
          for (const { name, work } of again) await this.attempt(name, work);
        },
      },
    });
  }

  /** The bar refills in place, and only once the server has saved it. A moment later the card moves on. */
  done(task: Task, when: { ago?: number; day?: string } = {}): Promise<void> {
    if (this.busy.has(task.id) || this.held.has(task.id)) return Promise.resolve();
    const id = newId();
    const earlier = when.ago !== undefined || when.day !== undefined;
    const pressed = dayHere();
    return this.attempt(task.name, async () => {
      this.busy = new Set(this.busy).add(task.id);
      try {
        const changed = await post<Changed>(`/api/tasks/${task.id}/done`, {
          id,
          // When it only gets through the next day, it still counts for the day you pressed Done.
          ...(when.day !== undefined ? { day: when.day } : { ago: (when.ago ?? 0) + dayHere() - pressed }),
        });
        const now = changed.home.tasks.find((entry) => entry.id === task.id)!;
        if (changed.already) {
          this.#show(changed.home);
          if (this.#steps.at(-1)?.taskId === task.id) this.#offerUndo();
          else this.note(`${task.name}: already done ${earlier ? 'that day' : 'today'}`);
          return;
        }
        // Keep the place it had, not the place it gets.
        this.held = new Map(this.held).set(task.id, this.held.get(task.id) ?? this.task(task.id) ?? task);
        this.#show(changed.home);
        if (changed.undo) {
          // A day before the last time only ends up in the history.
          const text = earlier && now.left === task.left ? 'added to the history' : leftText(now.left).toLowerCase();
          this.#steps.push({ text: `${now.name}: ${text}`, ticket: changed.undo, taskId: task.id });
          this.#offerUndo();
        }
        clearTimeout(this.#holdTimer);
        this.#holdTimer = window.setTimeout(() => this.#release(), 1100);
      } catch (error) {
        this.signedOut(error);
        throw error;
      } finally {
        const rest = new Set(this.busy);
        rest.delete(task.id);
        this.busy = rest;
      }
    });
  }

  #release(): void {
    if (this.pressing) {
      this.#holdTimer = window.setTimeout(() => this.#release(), 200);
      return;
    }
    const soon = [...document.querySelectorAll<HTMLElement>('[data-soon] [data-do]')];
    const at = soon.indexOf(document.activeElement as HTMLElement);
    const own = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-card]')?.dataset.card;
    const moves = at >= 0 && own !== undefined && this.held.has(own);
    // Working through the list by keyboard: go on with the next one.
    void glide(() => { this.held = new Map(); }, () => {
      if (!moves) return null;
      const left = document.querySelectorAll<HTMLElement>('[data-soon] [data-do]');
      return left[Math.min(at, left.length - 1)] ?? cardButton(own);
    });
  }

  pause = (task: Task) => this.attempt(task.name, () => this.change(`/api/tasks/${task.id}/pause`, {}, () => `${task.name}: paused`, () => cardButton(task.id)));
  resume = (task: Task) => this.attempt(task.name, () => this.change(`/api/tasks/${task.id}/resume`, {}, ({ home }) => `${task.name}: ${leftText(home.tasks.find(({ id }) => id === task.id)?.left ?? 0).toLowerCase()}`, () => cardButton(task.id)));

  /* ---- messages at the bottom ---- */

  /** Every step can be undone, one by one. The text always names the change that Undo takes back. */
  #offerUndo(): void {
    // What was not saved is more important, and stays until you have dealt with it.
    if (this.#failed.length) return;
    const step = this.#steps.at(-1)!;
    this.#showToast({ text: step.text, action: { label: 'Undo', run: () => this.undo() } }, 10_000);
    this.say(`${step.text}. Press Control Z to undo.`);
  }

  /** Also Ctrl+Z. The second half of a double tap doesn't take back one more. */
  undo = async (): Promise<void> => {
    const now = performance.now();
    if (this.#undoing || now - this.#lastUndo < 400 || this.#failed.length) return;
    const step = this.#steps.pop();
    if (!step) return;
    this.#lastUndo = now;
    this.#undoing = true;
    clearTimeout(this.#toastTimer);
    try {
      const { home } = await post<Changed>('/api/undo', { ticket: step.ticket });
      clearTimeout(this.#holdTimer);
      await glide(() => { this.held = new Map(); this.#show(home); }, () => (step.taskId ? cardButton(step.taskId) : null));
      if (this.#steps.length) this.#offerUndo();
      else this.hush();
      this.say(`Undone: ${step.text}`);
    } catch (error) {
      if (this.signedOut(error)) return;
      if ((error as Failure).kind === 'offline') {
        this.#steps.push(step);
        if (this.#failed.length) this.#offerRetry();
        else this.#showToast({ text: `Not undone: ${step.text}. There is no connection with Taska.`, action: { label: 'Try again', run: () => this.undo() } });
      } else this.note((error as Error).message);
    } finally {
      this.#undoing = false;
    }
  };

  note(text: string): void {
    this.#steps = [];
    if (this.#failed.length) return;
    this.#showToast({ text }, 6000);
  }

  /** Without a time it stays until you do something with it. */
  #showToast(toast: Toast, time?: number): void {
    clearTimeout(this.#toastTimer);
    this.toast = toast;
    this.say(toast.text);
    if (time === undefined) return;
    const hide = () => {
      if (document.querySelector('.toast:is(:hover, :focus-within)')) this.#toastTimer = window.setTimeout(hide, 2000);
      else this.hush();
    };
    this.#toastTimer = window.setTimeout(hide, time);
  }

  hush(): void {
    this.#steps = [];
    if (this.#failed.length) return;
    clearTimeout(this.#toastTimer);
    this.toast = null;
  }

  /** Empties it first, because a screen reader stays silent when the text is the same as before. */
  #sayTimer = 0;
  say(text: string): void {
    this.spoken = '';
    clearTimeout(this.#sayTimer);
    this.#sayTimer = window.setTimeout(() => { this.spoken = text; }, 60);
  }

  /* ---- windows ---- */

  /** Every window has its own step in the history of the browser, so its Back button closes one instead of leaving Taska. */
  open(...windows: Win[]): void {
    const [first] = windows;
    if (first?.kind === 'task' && this.held.has(first.id)) return;
    if (this.#travels.length) {
      this.#waiting = windows;
      return;
    }
    this.hush();
    this.#from = document.activeElement;
    for (const win of windows) this.next(win);
  }
  next = (win: Win): void => {
    if (this.#travels.length) return;
    history.pushState({ depth: this.windows.length + 1 }, '');
    this.windows = [...this.windows, win];
  };

  /** One window back. What you typed isn't thrown away without asking. */
  back = (): void => this.#leave(() => {
    // Not while the browser is still on its way: one step too many would leave Taska.
    if (this.windows.length && !this.#travels.length) this.#travel(1);
  });
  /** Closes all of them. */
  dismiss = (): void => this.#leave(() => this.close());

  #leave(go: () => void): void {
    if (this.typed) this.leaving = () => { this.typed = false; this.leaving = null; go(); };
    else go();
  }

  /** The browser answers a moment later, with `travelled`. */
  #travel(steps: number): void {
    this.#travels.push(steps);
    history.go(-steps);
    // In case it never answers.
    clearTimeout(this.#travelTimer);
    this.#travelTimer = window.setTimeout(() => { this.#travels = []; this.#openWaiting(); }, 1000);
  }
  #openWaiting(): boolean {
    const windows = this.#waiting;
    this.#waiting = null;
    if (windows) this.open(...windows);
    return windows !== null;
  }

  #leaveWindows(): void {
    this.typed = false;
    this.leaving = null;
    this.windows = [];
    // Where the browser will be when everything that was asked before has happened.
    const depth = this.#travels.reduce((left, steps) => left - steps, history.state?.depth ?? 0);
    if (depth > 0) this.#travel(depth);
  }

  /** The browser went back or forward, because we asked for it or because you pressed its button. */
  travelled(): void {
    const ours = this.#travels.shift() !== undefined;
    if (this.#travels.length) return;
    clearTimeout(this.#travelTimer);
    if (this.#openWaiting()) return;
    const depth = history.state?.depth ?? 0;
    const steps = this.windows.length - depth;
    if (steps <= 0) {
      // An old step from before a reload, or one you went forward to.
      if (!this.windows.length && depth) history.replaceState(null, '');
    } else if (this.typed && !ours) {
      // Stay where you are, and ask first.
      this.#travel(-steps);
      this.#leave(() => this.#travel(steps));
    } else if (depth) this.windows = this.windows.slice(0, depth);
    else this.close();
  }

  /** The focus goes back to where it was, or to what you name. */
  close = (focus?: () => HTMLElement | null): void => {
    if (!this.windows.length) return;
    const [first] = this.windows;
    this.#leaveWindows();
    void tick().then(() => {
      const from = this.#from?.isConnected ? (this.#from as HTMLElement) : first && 'id' in first ? cardButton(first.id) : null;
      (focus?.() ?? from ?? document.querySelector('main'))?.focus({ preventScroll: true });
    });
    this.rest(400);
    void this.refresh();
  };

  rest(time: number): void {
    this.resting = true;
    clearTimeout(this.#restTimer);
    this.#restTimer = window.setTimeout(() => { this.resting = false; }, time);
  }

  /* ---- how you look at it, remembered on this device ---- */

  look(view: 'time' | 'group'): void {
    this.view = view;
    remember('taska-view', view);
  }
  toggleRows(): void {
    this.rows = !this.rows;
    remember('taska-rows', this.rows ? 'yes' : 'no');
  }
}

export const cardButton = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"] .open`);

/** Changes the cards and lets them glide to their new place. Focus goes along. */
async function glide(change: () => void, focus?: () => HTMLElement | null | undefined): Promise<void> {
  const cards = () => [...document.querySelectorAll<HTMLElement>('[data-card]')];
  const before = cards();
  const old = new Map(before.map((card) => [card.dataset.card!, card.getBoundingClientRect()]));
  const active = document.activeElement as HTMLElement | null;
  const own = active?.closest<HTMLElement>('[data-card]');
  const id = own?.dataset.card;
  const at = own ? before.indexOf(own) : -1;
  const onDo = active?.matches('[data-do]') ?? false;
  change();
  await tick();

  const now = cards();
  const windowOpen = !!document.querySelector('dialog[open]');
  const target = focus?.();
  if (target) {
    // Before the cards start to glide: a browser takes a card that is on its way for one that is in view.
    target.scrollIntoView({ block: 'nearest' });
    if (!windowOpen) target.focus({ preventScroll: true });
  } else if (id && !windowOpen && !document.activeElement?.closest('[data-card]')) {
    // The card moved to another list, or it is gone and the one after it takes over.
    const card = now.find((entry) => entry.dataset.card === id);
    (card?.querySelector<HTMLElement>(onDo ? '[data-do]' : '.open') ?? now[Math.min(at, now.length - 1)]?.querySelector<HTMLElement>('.open') ?? document.querySelector('main'))?.focus({ preventScroll: true });
  } else if (active && !active.isConnected && !windowOpen) document.querySelector('main')?.focus({ preventScroll: true });

  const moves = now.map((card) => ({ card, from: old.get(card.dataset.card!), to: card.getBoundingClientRect() }));
  const moved = moves.some(({ from, to }) => !from || from.left !== to.left || from.top !== to.top) || now.length !== before.length;
  // Someone tapping along would otherwise hit the card that just slid under their finger.
  if (old.size && moved) taska.rest(450);
  if (!old.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const { card, from, to } of moves) {
    if (!from) card.animate([{ opacity: 0, transform: 'scale(.94)' }, {}], { duration: 260, easing: 'ease-out' });
    else if (from.left !== to.left || from.top !== to.top) {
      card.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, {}], { duration: 420, easing: 'cubic-bezier(.3,.7,.2,1)' });
    }
  }
}

export const taska = new Taska();
