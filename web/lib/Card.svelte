<script lang="ts">
  import type { Task } from '../../shared/api.ts';
  import Bar from './Bar.svelte';
  import { lookOf, statusOf } from './look.ts';
  import { taska } from './taska.svelte.ts';

  let { task, group = '' }: { task: Task; group?: string } = $props();
  const paused = $derived(task.state === 'paused');
</script>

<article class={['card', lookOf(task), taska.held.has(task.id) && 'fill']} data-card={task.id}>
  <button class="open" onclick={() => taska.open({ kind: 'task', id: task.id })}>
    <b>{task.name}</b>
    {#if group}<small>{group}</small>{/if}
    <span>{statusOf(task)}</span>
  </button>
  <Bar {task} />
  <button class="do" data-do aria-busy={taska.busy.has(task.id)} aria-label="{task.name}: {paused ? 'resume' : 'done'}" onclick={() => (paused ? taska.resume(task) : taska.done(task))}>
    {paused ? 'Resume' : 'Done'}
  </button>
</article>
