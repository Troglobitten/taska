<script lang="ts" module>
  /** Lets a field know whether the last answer was about it. */
  export type Wrong = { field: string | undefined; text: string } | null;
</script>

<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { Failure } from './api.ts';
  import { taska } from './taska.svelte.ts';

  let { save, label, busyLabel = label, children, aside, wide = false }: {
    save: () => Promise<unknown>;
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

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    busy = true;
    wrong = null;
    try {
      await save();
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

  // A message about a field stands next to it. Without such a field it stands at the bottom.
  let shown = $state(true);
  $effect(() => { shown = !!wrong && !(wrong.field && form.querySelector(`[name="${wrong.field}"]`)); });
</script>

<form class="box flat" bind:this={form} onsubmit={submit} novalidate autocomplete="off">
  {@render children(wrong)}
  {#if wrong && shown}<p class="err" role="alert">{wrong.text}</p>{/if}
  <div class={wide ? '' : 'foot'}>
    {@render aside?.()}
    <button class={['btn go', wide && 'wide']} aria-disabled={busy}>{busy ? busyLabel : label}</button>
  </div>
</form>
