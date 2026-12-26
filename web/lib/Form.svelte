<script lang="ts" module>
  /** Lets a field know whether the last answer was about it. */
  export type Wrong = { field: string | undefined; text: string } | null;
</script>

<script lang="ts">
  import { onDestroy, tick, type Snippet } from 'svelte';
  import { Failure } from './api.ts';
  import { taska } from './taska.svelte.ts';

  let { save, saved, label, busyLabel = label, children, aside, wide = false }: {
    save: () => Promise<unknown>;
    /** Closes the window, usually. Not called when you already left it before the answer came. */
    saved?: () => void;
    label: string;
    busyLabel?: string;
    children: Snippet<[Wrong]>;
    /** What stands to the left of the main button. */
    aside?: Snippet;
    wide?: boolean;
  } = $props();

  let wrong = $state<Wrong>(null);
  let busy = $state(false);
  let form: HTMLFormElement;
  let here = true;
  onDestroy(() => { here = false; });

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    wrong = null;
    try {
      await save();
      if (!here) return;
      taska.typed = false;
      saved?.();
    } catch (error) {
      if (!(error instanceof Failure)) throw error;
      if (taska.signedOut(error)) return;
      wrong = { field: error.field, text: error.kind === 'offline' ? 'Not saved. There is no connection with Taska. Try again in a moment.' : error.message };
      await tick();
      const field = error.field && form?.querySelector<HTMLElement>(`[name="${error.field}"]`);
      if (field) field.focus();
      else form?.querySelector('.err')?.scrollIntoView({ block: 'nearest' });
    } finally {
      busy = false;
    }
  }

  // What you typed is asked about before a window throws it away.
  function typing({ target }: Event) {
    if (form.closest('dialog') && (target as HTMLInputElement).type !== 'file') taska.typed = true;
  }

  let shown = $state(true);
  // A message about a field stands next to it. Without such a field it stands at the bottom.
  $effect(() => { shown = !!wrong && !(wrong.field && form.querySelector(`[name="${wrong.field}"]`)); });
</script>

<form class="box flat" bind:this={form} onsubmit={submit} oninput={typing} novalidate autocomplete="off">
  {@render children(wrong)}
  <div class="last">
    {#if wrong && shown}<p class="err" role="alert">{wrong.text}</p>{/if}
    <div class={wide ? '' : 'foot'}>
      {@render aside?.()}
      <button class={['btn go', wide && 'wide']} aria-disabled={busy}>{busy ? busyLabel : label}</button>
    </div>
  </div>
</form>
