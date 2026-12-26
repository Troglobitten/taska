<script lang="ts">
  import type { TrashedTask } from '../../shared/api.ts';
  import { get } from '../lib/api.ts';
  import Loading from '../lib/Loading.svelte';
  import { plural, takeFocus } from '../lib/look.ts';
  import { cardButton, taska } from '../lib/taska.svelte.ts';

  let sure = $state(false);
  function putBack({ id, name }: TrashedTask) {
    taska.close();
    void taska.attempt(name, () => taska.change(`/api/tasks/${id}/restore`, {}, () => `${name}: put back`, () => cardButton(id)));
  }
  function empty(tasks: TrashedTask[]) {
    taska.close();
    void taska.attempt('The trash', () => taska.change('/api/trash/empty', { ids: tasks.map(({ id }) => id) }, () => 'The trash is empty'));
  }
</script>

<Loading load={() => get<TrashedTask[]>('/api/trash')}>
  {#snippet children(tasks)}
    <ul class="items">
      {#each tasks as task (task.id)}
        <li class="item"><span>{task.name}</span><button class="btn quiet end" aria-label="Put back {task.name}" onclick={() => putBack(task)}>Put back</button></li>
      {:else}
        <li class="help">The trash is empty.</li>
      {/each}
    </ul>
    {#if sure}
      <p {@attach takeFocus}>This erases {plural(tasks.length, 'task')} and the history for good. You can't undo it.</p>
      <div class="foot"><button class="btn quiet start" onclick={() => { sure = false; }}>Keep them</button><button class="btn go erase" onclick={() => empty(tasks)}>Erase for good</button></div>
    {:else if tasks.length}
      <div class="foot"><button class="btn quiet start" onclick={() => { sure = true; }}>Empty the trash</button></div>
    {/if}
  {/snippet}
</Loading>
