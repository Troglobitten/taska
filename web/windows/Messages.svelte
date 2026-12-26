<script lang="ts">
  import type { MessageSettings, SettingsPage } from '../../shared/api.ts';
  import Icon from '../lib/Icon.svelte';
  import Loading from '../lib/Loading.svelte';
  import { settings } from '../lib/settings.svelte.ts';
  import { taska } from '../lib/taska.svelte.ts';

  const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  let wrong = $state('');
  // Changes to make sure a refused choice jumps back to what is really saved.
  let attempt = $state(0);

  /** What you chose, until the server has saved all of it. Two quick changes must not overwrite each other. */
  let chosen = $state.raw<MessageSettings | null>(null);
  let saving = false;

  async function set(change: Partial<MessageSettings>) {
    wrong = '';
    chosen = { ...(chosen ?? settings.page!.messages), ...change };
    if (saving) return;
    saving = true;
    try {
      while (chosen) {
        const sending: MessageSettings = chosen;
        await settings.save('/api/settings/messages', sending);
        if (chosen === sending) chosen = null;
      }
    } catch (error) {
      chosen = null;
      if (taska.signedOut(error)) return;
      wrong = `Not saved. ${(error as Error).message}`;
      attempt++;
    } finally {
      saving = false;
    }
  }
</script>

<Loading load={() => (settings.page ? Promise.resolve(settings.page) : settings.load())}>
  {#snippet children(first)}{@render content(settings.page ?? first)}{/snippet}
</Loading>

{#snippet content({ messages: saved, connection }: SettingsPage)}
  {const messages = $derived(chosen ?? saved)}
  {#if !connection}
    <p>Taska can send a message to your phone when something is about now. For that you use ntfy, a free app.</p>
    <button class="btn go wide" onclick={() => taska.next({ kind: 'connection' })}>Connect your phone</button>
  {:else}
    {#key attempt}
      <div class="items">
        <div class="item"><label for="daily">Daily message</label><input class="sw" type="checkbox" role="switch" id="daily" checked={messages.daily} onchange={({ currentTarget }) => set({ daily: currentTarget.checked })} /></div>
        {#if messages.daily}
          <div class="item"><label for="time">Time</label><input class="t" type="time" id="time" value={messages.dailyTime} onchange={({ currentTarget }) => currentTarget.value && set({ dailyTime: currentTarget.value })} /></div>
          <fieldset class="item daybox">
            <legend class="vh">Days</legend>
            <div class="days">
              {#each DAYS as day, index (day)}
                <label><input type="checkbox" aria-label={day} checked={messages.days[index]} onchange={({ currentTarget }) => set({ days: messages.days.with(index, currentTarget.checked) })} /><span>{day[0]}</span></label>
              {/each}
            </div>
          </fieldset>
          <div class="item"><label for="mention">Mention</label>
            <select class="t" id="mention" value={messages.mention} onchange={({ currentTarget }) => set({ mention: currentTarget.value as MessageSettings['mention'] })}>
              <option value="once">Each task once</option><option value="daily">Until it is done</option>
            </select>
          </div>
        {/if}
        <div class="item"><label for="hide">Hide task names</label><input class="sw" type="checkbox" role="switch" id="hide" checked={messages.hideNames} onchange={({ currentTarget }) => set({ hideNames: currentTarget.checked })} /></div>
        <button class="item" onclick={() => taska.next({ kind: 'connection' })}><span>Connection to ntfy</span><em>{connection.error ? 'Not working' : 'Working'}</em><Icon name="next" size={18} /></button>
      </div>
    {/key}
    {#if messages.daily}<p class="help">Tasks that come round in less than a week are left out, unless you choose a message when you edit them.</p>{/if}
    {#if wrong}<p class="err" role="alert">{wrong}</p>{/if}
  {/if}
{/snippet}
