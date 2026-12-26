<script lang="ts">
  import { untrack } from 'svelte';
  import type { HistoryDay } from '../../shared/api.ts';
  import { amount, leftText } from '../../shared/time.ts';
  import { get } from '../lib/api.ts';
  import Loading from '../lib/Loading.svelte';
  import { dateText } from '../lib/look.ts';
  import { cardButton, taska } from '../lib/taska.svelte.ts';

  let { win }: { win: { id: string } } = $props();
  // Fixed, because it is still needed after this window has closed.
  const id = untrack(() => win.id);

  function remove(day: string) {
    taska.close();
    void taska.attempt(() => taska.change(`/api/tasks/${id}/history/remove`, { day }, ({ home }) => {
      const task = home.tasks.find((entry) => entry.id === id);
      return task ? `${task.name}: ${task.state === 'paused' ? 'entry removed' : leftText(task.left).toLowerCase()}` : null;
    }, () => cardButton(id)));
  }
</script>

<Loading load={() => get<HistoryDay[]>(`/api/tasks/${id}/history`)}>
  {#snippet children(days)}
    <ul class="items">
      {#each days as { day, ago } (day)}
        <li class="item">
          <span>{ago === 0 ? 'Today' : `${amount(ago)} ago`}</span><em>{dateText(day)}</em>
          <button class="btn quiet end" aria-label="Remove {dateText(day)}" onclick={() => remove(day)}>Remove</button>
        </li>
      {:else}
        <li class="help">Nothing logged yet.</li>
      {/each}
    </ul>
  {/snippet}
</Loading>
