<script lang="ts">
  import type { Home, Task } from '../../shared/api.ts';
  import Card from './Card.svelte';
  import Icon from './Icon.svelte';
  import { bySoonest } from './look.ts';
  import { taska } from './taska.svelte.ts';

  let { home }: { home: Home } = $props();

  const names = $derived(new Map(home.groups.map(({ id, name }) => [id, name])));
  // A card that was just done is sorted as if it still had its old time left, until it moves on.
  const place = (task: Task) => taska.held.get(task.id) ?? task;
  const sorted = $derived([...home.tasks].sort((a, b) => bySoonest(place(a), place(b))));
  const soon = $derived(sorted.filter((task) => ['late', 'now'].includes(place(task).state)));
  const later = $derived(sorted.filter((task) => place(task).state === 'later'));
  const paused = $derived(sorted.filter((task) => place(task).state === 'paused'));
  const sections = $derived([...home.groups, null].map((group) => ({
    group,
    tasks: [...soon, ...later, ...paused].filter((task) => task.groupId === (group?.id ?? null)),
  })).filter(({ tasks }) => tasks.length));
</script>

{#snippet grid(tasks: Task[], withGroup: boolean)}
  <div class={['grid', taska.rows && 'list']}>
    {#each tasks as task (task.id)}
      <Card {task} group={withGroup && task.groupId ? names.get(task.groupId) : ''} />
    {/each}
  </div>
{/snippet}

{#if !home.tasks.length}
  <p class="calm">Nothing here yet. Add the first thing that comes round again.</p>
{:else if taska.view === 'time'}
  {#if soon.length}
    <section data-soon><h2>About now</h2>{@render grid(soon, true)}</section>
  {:else}
    <p class="calm">Nothing needs doing right now.</p>
  {/if}
  {#if later.length}<section><h2>Coming up</h2>{@render grid(later, true)}</section>{/if}
  {#if paused.length}<section><h2>Paused</h2>{@render grid(paused, true)}</section>{/if}
{:else}
  <div class={taska.rows ? '' : 'panels'}>
    {#each sections as { group, tasks } (group?.id ?? '')}
      <section class={taska.rows ? 'part' : 'panel'} aria-label={group?.name ?? 'No group'}>
        {#if group}
          <h2><button class="gname" data-group={group.id} aria-label="{group.name}, edit group" onclick={() => taska.open({ kind: 'group', id: group.id })}>
            {group.name}<Icon name="pen" size={15} />
          </button></h2>
        {:else}
          <h2 class="gname">No group</h2>
        {/if}
        {@render grid(tasks, false)}
      </section>
    {/each}
  </div>
{/if}
