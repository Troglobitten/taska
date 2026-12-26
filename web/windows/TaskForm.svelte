<script lang="ts">
  import { untrack } from 'svelte';
  import type { MessageKind, Task } from '../../shared/api.ts';
  import { amount, fullTime, toDay, unitWord, type Unit } from '../../shared/time.ts';
  import { Failure, newId } from '../lib/api.ts';
  import Field from '../lib/Field.svelte';
  import Form from '../lib/Form.svelte';
  import { cardButton, taska } from '../lib/taska.svelte.ts';

  let { win }: { win: { id?: string } } = $props();

  // What it was when the window opened. A change on another device must not move under your hands.
  const start: Task | undefined = untrack(() => (win.id ? taska.task(win.id) : undefined));
  let task = $state.raw(start);
  let groups = $state.raw(untrack(() => taska.home?.groups ?? []));
  const today = untrack(() => toDay(taska.home?.today) ?? 0);
  const id = start?.id ?? newId();

  let name = $state(start?.name ?? '');
  let every = $state<number | null>(start?.every ?? 1);
  let unit = $state<Unit>(start?.unit ?? 'w');
  let group = $state(start?.groupId ?? '');
  let newGroup = $state('');
  let notes = $state(start?.notes ?? '');
  let messageBefore = $state(start?.messageBefore ?? 0);
  let messageTime = $state(start?.messageTime ?? '18:30');

  // Only while a task was never done. It starts at "Just done" and stays there until you slide it.
  const withSlider = $derived(!task?.hasHistory);
  const full = $derived(fullTime(today, Math.min(999, Math.max(1, Math.trunc(every ?? 1) || 1)), unit));
  let picked = $state<number | null>(start ? Math.max(0, start.left) : null);
  let moved = $state(false);

  // Until you choose something yourself it follows the rhythm: what comes round in less than a week stays out of the daily message.
  const usual = (round: number): MessageKind => (round < 7 ? 'none' : 'daily');
  let chosen = $state<MessageKind | null>(null);
  const message = $derived(chosen ?? (!task || task.message === usual(task.full) ? usual(full) : task.message));
  const left = $derived(Math.min(full, picked ?? full));

  const LEADS = [[0, 'When time is up'], [1, '1 day before'], [3, '3 days before'], [7, '1 week before'], [14, '2 weeks before']] as const;
  const leads = $derived(LEADS.some(([days]) => days === task?.messageBefore) || !task ? LEADS : [...LEADS, [task.messageBefore, `${amount(task.messageBefore)} before`] as const]);

  /** Someone else changed it while you were typing. Their change comes in, except where you changed something yourself. */
  function takeOver(now: Task, was: Task): void {
    if (name === was.name) name = now.name;
    if (every === was.every && unit === was.unit) ({ every, unit } = now);
    if (group === (was.groupId ?? '')) group = now.groupId ?? '';
    if (notes === was.notes) notes = now.notes;
    if (messageBefore === was.messageBefore && messageTime === was.messageTime) ({ messageBefore, messageTime } = now);
    task = now;
  }

  async function save() {
    try {
      await send();
    } catch (error) {
      if (error instanceof Failure && error.kind === 'refused') {
        await taska.refresh();
        const now = taska.task(id);
        if (task && now && now.version !== task.version) takeOver(now, task);
        groups = taska.home?.groups ?? [];
        if (group && group !== '+' && !groups.some((entry) => entry.id === group)) group = '';
      }
      throw error;
    }
  }
  async function send() {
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
  }
  function remove() {
    taska.close();
    const was = task?.name ?? '';
    void taska.attempt(was, () => taska.change(`/api/tasks/${id}/delete`, {}, () => `${was}: deleted`));
  }
</script>

<Form {save} saved={() => taska.close(() => cardButton(id))} label={task ? 'Save' : 'Add task'}>
  {#snippet children(wrong)}
    <Field label="Name" id="name" names={['name']} {wrong}>
      {#snippet children(marks)}<input class="t" id="name" name="name" bind:value={name} data-first={task ? undefined : true} {...marks('name')} />{/snippet}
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
          <input class="t" name="newGroup" placeholder="Name of the new group" aria-label="Name of the new group" {@attach (input: HTMLElement) => input.focus()} bind:value={newGroup} {...marks('newGroup')} />
        {/if}
      {/snippet}
    </Field>
    {#if task}
      <Field label="Notes" id="notes" names={['notes']} {wrong}>
        {#snippet children(marks)}<textarea class="t" id="notes" name="notes" bind:value={notes} {...marks('notes')}></textarea>{/snippet}
      </Field>
      <Field label="Phone message" id="message" names={['message', 'messageBefore', 'messageTime']} {wrong}>
        {#snippet children(marks)}
          <select class="t" id="message" name="message" bind:value={() => message, (value) => { chosen = value; }}>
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
          {#if message !== 'none' && !taska.home?.connected}<p class="help">No phone is connected yet. You can do that in Settings.</p>{/if}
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
