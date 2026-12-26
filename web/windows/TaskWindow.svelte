<script lang="ts">
  import { everyText, leftText } from '../../shared/time.ts';
  import Bar from '../lib/Bar.svelte';
  import { lookOf, statusOf } from '../lib/look.ts';
  import { taska } from '../lib/taska.svelte.ts';

  let { win }: { win: { id: string } } = $props();
  const task = $derived(taska.task(win.id));
  const paused = $derived(task?.state === 'paused');
  const group = $derived(taska.home?.groups.find(({ id }) => id === task?.groupId)?.name);
</script>

{#if task}
  <div class={['time card', lookOf(task)]}>
    <p>{statusOf(task)}</p>
    <small>{[everyText(task.every, task.unit), group, paused && `${task.left < 0 ? 'was ' : ''}${leftText(task.left).toLowerCase()}`].filter(Boolean).join(' · ')}</small>
    <Bar {task} />
  </div>
  {#if task.notes}<p class="note">{task.notes}</p>{/if}
  {#if paused}
    <button class="btn go wide" onclick={() => { void taska.resume(task); taska.close(); }}>Resume</button>
  {:else}
    <button class="btn go wide" onclick={() => { void taska.done(task); taska.close(); }}>Mark as done</button>
  {/if}
  <div class="foot even">
    {#if !paused}
      <button class="btn quiet" onclick={() => taska.next({ kind: 'earlier', id: task.id })}>Done earlier</button>
      <button class="btn quiet" onclick={() => { void taska.pause(task); taska.close(); }}>Pause</button>
    {/if}
    <button class="btn quiet" onclick={() => taska.next({ kind: 'edit', id: task.id })}>Edit</button>
    {#if task.hasHistory}<button class="btn quiet" onclick={() => taska.next({ kind: 'history', id: task.id })}>History</button>{/if}
  </div>
{/if}
