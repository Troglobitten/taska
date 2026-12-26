import { tick } from 'svelte';
import type { Changed, Home, Session, Task } from '../../shared/api.ts';
import { leftText } from '../../shared/time.ts';
import { Failure, get, newId, post } from './api.ts';

export type Win =
  | { kind: 'task' | 'earlier' | 'history' | 'edit'; id: string }
  | { kind: 'group'; id: string }
  | { kind: 'add' | 'settings' | 'messages' | 'connection' | 'backups' | 'account' | 'password' | 'more' | 'trash' | 'import' | 'time-zone' };

type Toast = { text: string; action?: { label: string; run: () => void } };
type Step = { text: string; ticket: string; taskId: string | null };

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
  /** True right after a window closed, so the second half of a double click doesn't land on a card. */
  resting = $state(false);

  #steps: Step[] = [];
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
    try {
      const { stage } = await get<Session>('/api/session');
      if (stage === 'ready') this.#show(await get<Home>('/api/home'));
      this.stage = stage;
    } catch {
      this.stage = 'unreachable';
    }
  }

  async refresh(): Promise<void> {
    if (this.stage !== 'ready' || this.busy.size || this.held.size) return;
    const asked = ++this.#latest;
    try {
      const home = await get<Home>('/api/home');
      // Something changed while this was on its way, so it may be older than what is on screen.
      if (asked !== this.#latest || this.busy.size || this.held.size) return;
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
    this.windows = [];
    this.hush();
    this.home = null;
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

  /** For buttons on the cards: when it fails you can try again. The same id makes sure it never counts twice. */
  async attempt(work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (error.kind === 'signed-out') return;
      this.#steps = [];
      this.#showToast({
        text: error.kind === 'offline' ? 'Not saved. There is no connection with Taska.' : error.message,
        ...(error.kind === 'offline' && { action: { label: 'Try again', run: () => { this.hush(); void this.attempt(work); } } }),
      }, error.kind === 'offline' ? 60_000 : 8000);
      if (error.kind === 'refused') void this.refresh();
    }
  }

  /** The bar refills in place, and only once the server has saved it. A moment later the card moves on. */
  done(task: Task, when: { ago?: number; day?: string } = {}): Promise<void> {
    if (this.busy.has(task.id) || this.held.has(task.id)) return Promise.resolve();
    const id = newId();
    const earlier = when.ago !== undefined || when.day !== undefined;
    return this.attempt(async () => {
      this.busy = new Set(this.busy).add(task.id);
      try {
        const changed = await post<Changed>(`/api/tasks/${task.id}/done`, { id, ...when });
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
          this.#steps.push({ text: `${now.name}: ${leftText(now.left).toLowerCase()}`, ticket: changed.undo, taskId: task.id });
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

  pause = (task: Task) => this.attempt(() => this.change(`/api/tasks/${task.id}/pause`, {}, () => `${task.name}: paused`, () => cardButton(task.id)));
  resume = (task: Task) => this.attempt(() => this.change(`/api/tasks/${task.id}/resume`, {}, ({ home }) => `${task.name}: ${leftText(home.tasks.find(({ id }) => id === task.id)?.left ?? 0).toLowerCase()}`, () => cardButton(task.id)));

  /* ---- messages at the bottom ---- */

  /** Every step can be undone, one by one. The text always names the change that Undo takes back. */
  #offerUndo(): void {
    const step = this.#steps.at(-1)!;
    this.#showToast({ text: step.text, action: { label: 'Undo', run: () => void this.#undo() } }, 8000);
    this.spoken = `${step.text}. Undo is available.`;
  }

  async #undo(): Promise<void> {
    const step = this.#steps.at(-1);
    if (!step) return this.hush();
    clearTimeout(this.#toastTimer);
    try {
      const { home } = await post<Changed>('/api/undo', { ticket: step.ticket });
      this.#steps.pop();
      clearTimeout(this.#holdTimer);
      await glide(() => { this.held = new Map(); this.#show(home); }, () => (step.taskId ? cardButton(step.taskId) : null));
      if (this.#steps.length) this.#offerUndo();
      else this.hush();
      this.spoken = 'Undone.';
    } catch (error) {
      if (this.signedOut(error)) return;
      if ((error as Failure).kind === 'offline') this.#showToast({ text: 'Not undone. There is no connection with Taska.', action: { label: 'Try again', run: () => void this.#undo() } }, 60_000);
      else this.note((error as Error).message);
    }
  }

  note(text: string): void {
    this.#steps = [];
    this.#showToast({ text }, 5000);
  }

  #showToast(toast: Toast, time: number): void {
    clearTimeout(this.#toastTimer);
    this.toast = toast;
    this.spoken = toast.text;
    const hide = () => {
      if (document.querySelector('.toast:is(:hover, :focus-within)')) this.#toastTimer = window.setTimeout(hide, 2000);
      else this.hush();
    };
    this.#toastTimer = window.setTimeout(hide, time);
  }

  hush(): void {
    clearTimeout(this.#toastTimer);
    this.toast = null;
    this.#steps = [];
  }

  /* ---- windows ---- */

  open(win: Win): void {
    if (win.kind === 'task' && this.held.has(win.id)) return;
    this.hush();
    this.#from = document.activeElement;
    this.windows = [win];
  }
  next = (win: Win): void => { this.windows = [...this.windows, win]; };
  back = (): void => { if (this.windows.length > 1) this.windows = this.windows.slice(0, -1); else this.close(); };
  /** The focus goes back to where it was, or to what you name. */
  close = (focus?: () => HTMLElement | null): void => {
    if (!this.windows.length) return;
    const [first] = this.windows;
    this.windows = [];
    void tick().then(() => {
      const from = this.#from?.isConnected ? (this.#from as HTMLElement) : first && 'id' in first ? cardButton(first.id) : null;
      (focus?.() ?? from)?.focus({ preventScroll: !focus });
    });
    this.resting = true;
    clearTimeout(this.#restTimer);
    this.#restTimer = window.setTimeout(() => { this.resting = false; }, 400);
    void this.refresh();
  };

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
  const old = new Map(cards().map((card) => [card.dataset.card!, card.getBoundingClientRect()]));
  const active = document.activeElement as HTMLElement | null;
  const inCard = active?.closest<HTMLElement>('[data-card]')?.dataset.card;
  const onDo = active?.matches('[data-do]') ?? false;
  change();
  await tick();
  const target = focus?.();
  if (target && !document.querySelector('dialog[open]')) target.focus();
  else if (inCard && !document.activeElement?.closest('[data-card], dialog')) {
    document.querySelector<HTMLElement>(`[data-card="${inCard}"] ${onDo ? '[data-do]' : '.open'}`)?.focus({ preventScroll: true });
  }
  if (!old.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const moves = cards().map((card) => ({ card, from: old.get(card.dataset.card!), to: card.getBoundingClientRect() }));
  for (const { card, from, to } of moves) {
    if (!from) card.animate([{ opacity: 0, transform: 'scale(.94)' }, {}], { duration: 260, easing: 'ease-out' });
    else if (from.left !== to.left || from.top !== to.top) {
      card.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, {}], { duration: 420, easing: 'cubic-bezier(.3,.7,.2,1)' });
    }
  }
}

export const taska = new Taska();
