<script lang="ts">
  import { amount, toDay, toIso } from '../../shared/time.ts';
  import { taska } from '../lib/taska.svelte.ts';

  let { win }: { win: { id: string } } = $props();
  const task = $derived(taska.task(win.id));
  const today = $derived(taska.home?.today ?? '');
  let day = $state('');
  let wrong = $state('');

  function save(when: { ago: number } | { day: string }) {
    if (!task) return;
    void taska.done(task, when);
    taska.close();
  }
  function submit(event: SubmitEvent) {
    event.preventDefault();
    const picked = toDay(day);
    if (picked === null || picked > toDay(today)! || picked < toDay(today)! - 3650) wrong = 'Pick today or a day in the past ten years.';
    else save({ day });
  }
</script>

<p class="help">{task?.name}</p>
<div class="chips">
  {#each [1, 2, 3, 7] as ago (ago)}
    <button class="chip" onclick={() => save({ ago })}>{ago === 7 ? '1 week' : amount(ago)}</button>
  {/each}
</div>
<form class="f" onsubmit={submit} novalidate>
  <label for="day">Or pick a day</label>
  <div class="with">
    <input class="t" type="date" id="day" bind:value={day} min={today && toIso(toDay(today)! - 3650)} max={today} aria-invalid={wrong ? true : undefined} aria-describedby={wrong ? 'day-wrong' : undefined} />
    <button class="btn go">Save</button>
  </div>
  {#if wrong}<p class="err" id="day-wrong" role="alert">{wrong}</p>{/if}
</form>
