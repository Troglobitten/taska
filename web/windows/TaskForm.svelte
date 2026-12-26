<script lang="ts">
  import { untrack } from 'svelte';
  import type { MessageKind, Task } from '../../shared/api.ts';
  import { amount, fullTime, toDay, unitWord, type Unit } from '../../shared/time.ts';
  import { newId } from '../lib/api.ts';
  import Field from '../lib/Field.svelte';
  import Form from '../lib/Form.svelte';
  import { cardButton, taska } from '../lib/taska.svelte.ts';

  let { win }: { win: { id?: string } } = $props();

  // What it was when the window opened. A change on another device must not move under your hands.
  const task: Task | undefined = untrack(() => (win.id ? taska.task(win.id) : undefined));
  const groups = untrack(() => taska.home?.groups ?? []);
  const today = untrack(() => toDay(taska.home?.today) ?? 0);
  const id = task?.id ?? newId();

  let name = $state(task?.name ?? '');
  let every = $state<number | null>(task?.every ?? 1);
  let unit = $state<Unit>(task?.unit ?? 'w');
  let group = $state(task?.groupId ?? '');
  let newGroup = $state('');
  let notes = $state(task?.notes ?? '');
  let message = $state<MessageKind>(task?.message ?? 'daily');
  let messageBefore = $state(task?.messageBefore ?? 0);
  let messageTime = $state(task?.messageTime ?? '18:30');

  // Only while a task was never done. It starts at "Just done" and stays there until you slide it.
  const withSlider = !task?.hasHistory;
  const full = $derived(fullTime(today, Math.min(999, Math.max(1, Math.trunc(every ?? 1) || 1)), unit));
  let picked = $state<number | null>(task ? Math.max(0, task.left) : null);
  let moved = $state(false);
  const left = $derived(Math.min(full, picked ?? full));

  const LEADS = [[0, 'When time is up'], [1, '1 day before'], [3, '3 days before'], [7, '1 week before'], [14, '2 weeks before']] as const;
  const leads = LEADS.some(([days]) => days === task?.messageBefore) || !task ? LEADS : [...LEADS, [task.messageBefore, `${amount(task.messageBefore)} before`] as const];

  async function save() {
    const body = {
      name, every, unit,
      ...(group === '+' ? { newGroup } : { groupId: group || null }),
    };
    if (!task) {
      await taska.change('/api/tasks', { ...body, id, left }, () => `${name.trim()} added`, () => cardButton(id));
    } else {
      await taska.change(`/api/tasks/${id}`, { ...body, notes, message, messageBefore, messageTime, version: task.version, ...(moved && { left }) },
        ({ undo }) => (undo ? `${name.trim()}: saved` : null), () => cardButton(id));
    }
    taska.close(() => cardButton(id));
  }
  function remove() {
    taska.close();
    void taska.attempt(() => taska.change(`/api/tasks/${id}/delete`, {}, () => `${task?.name}: deleted`));
  }
</script>

<Form {save} label={task ? 'Save' : 'Add task'}>
  {#snippet children(wrong)}
    <Field label="Name" id="name" names={['name']} {wrong}>
      {#snippet children(marks)}<input class="t" id="name" name="name" maxlength="80" bind:value={name} data-first={task ? undefined : true} {...marks('name')} />{/snippet}
    </Field>
    <Field label="Every" id="every" names={['every', 'unit']} {wrong}>
      {#snippet children(marks)}
        <div class="two">
          <input class="t" id="every" name="every" type="number" inputmode="numeric" min="1" max="999" bind:value={every} {...marks('every')} />
          <select class="t" name="unit" aria-label="Unit" bind:value={unit}>
            {#each ['d', 'w', 'm', 'y'] as const as option (option)}<option value={option}>{unitWord(option, every ?? 2)}</option>{/each}
          </select>
        </div>
      {/snippet}
    </Field>
    <Field label="Group" id="group" names={['group', 'newGroup']} {wrong}>
      {#snippet children(marks)}
        <select class="t" id="group" name="group" bind:value={group} {...marks('group')}>
          <option value="">No group</option>
          {#each groups as { id, name } (id)}<option value={id}>{name}</option>{/each}
          <option value="+">New group…</option>
        </select>
        {#if group === '+'}
          <input class="t" name="newGroup" maxlength="40" placeholder="Name of the new group" aria-label="Name of the new group" {@attach (input: HTMLElement) => input.focus()} bind:value={newGroup} {...marks('newGroup')} />
        {/if}
      {/snippet}
    </Field>
    {#if task}
      <Field label="Notes" id="notes" names={['notes']} {wrong}>
        {#snippet children(marks)}<textarea class="t" id="notes" name="notes" maxlength="2000" bind:value={notes} {...marks('notes')}></textarea>{/snippet}
      </Field>
      <Field label="Phone message" id="message" names={['message', 'messageBefore', 'messageTime']} {wrong}>
        {#snippet children(marks)}
          <select class="t" id="message" name="message" bind:value={message}>
            <option value="daily">In the daily message</option>
            <option value="own">Its own message</option>
            <option value="none">None</option>
          </select>
          {#if message === 'own'}
            <div class="two even">
              <select class="t" name="messageBefore" aria-label="When" bind:value={messageBefore} {...marks('messageBefore')}>{#each leads as [days, text] (days)}<option value={days}>{text}</option>{/each}</select>
              <input class="t" type="time" name="messageTime" aria-label="Time" bind:value={messageTime} {...marks('messageTime')} />
            </div>
          {/if}
        {/snippet}
      </Field>
    {/if}
    {#if withSlider}
      <div class="f">
        <div class="lr"><label for="left">Time left</label><output for="left">{left ? amount(left) : 'Today'}</output></div>
        <input type="range" id="left" name="left" min="0" max={full} step="1" value={left} aria-valuetext={left ? amount(left) : 'Today'}
          oninput={({ currentTarget }) => { picked = +currentTarget.value === full ? null : +currentTarget.value; moved = true; }} />
        <div class="ends" aria-hidden="true"><span>Today</span><span>Just done</span></div>
      </div>
    {/if}
  {/snippet}
  {#snippet aside()}
    {#if task}<button type="button" class="btn quiet start" onclick={remove}>Delete</button>{/if}
  {/snippet}
</Form>
