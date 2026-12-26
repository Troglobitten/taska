<script lang="ts" generics="T">
  import type { Snippet } from 'svelte';
  import { taska } from './taska.svelte.ts';

  let { load, children }: { load: () => Promise<T>; children: Snippet<[T]> } = $props();

  let value = $state.raw<T>();
  let wrong = $state('');
  async function start() {
    wrong = '';
    try {
      value = await load();
    } catch (error) {
      if (!taska.signedOut(error)) wrong = (error as Error).message;
    }
  }
  void start();
</script>

{#if value !== undefined}
  {@render children(value)}
{:else if wrong}
  <p class="err" role="alert">{wrong}</p>
  <button class="btn quiet" onclick={start}>Try again</button>
{:else}
  <p class="help patient" role="status">Loading…</p>
{/if}
