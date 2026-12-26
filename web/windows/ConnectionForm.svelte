<script lang="ts">
  import { untrack } from 'svelte';
  import type { SettingsPage } from '../../shared/api.ts';
  import Field from '../lib/Field.svelte';
  import Form from '../lib/Form.svelte';
  import { settings } from '../lib/settings.svelte.ts';
  import { taska } from '../lib/taska.svelte.ts';

  let { page }: { page: SettingsPage } = $props();
  const { connection, suggestedTopic, baseUrl } = untrack(() => page);

  const atThisComputer = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  let topic = $state(connection?.topic ?? suggestedTopic);
  let server = $state(connection?.server ?? 'https://ntfy.sh');
  let token = $state('');
  let removeToken = $state(false);
  let clickUrl = $state(connection ? connection.clickUrl : (baseUrl ?? (atThisComputer ? '' : location.origin)));
  let sent = $state(false);
  let arrived = $state<boolean | null>(null);
  let copied = $state(false);

  const publicServer = $derived(/^(https?:\/\/)?ntfy\.sh\/?$/i.test(server.trim()));
  const sameServer = $derived(server.trim().replace(/\/$/, '') === connection?.server);
  const advanced = !!connection && (connection.server !== 'https://ntfy.sh' || connection.hasToken);

  async function save() {
    await settings.save('/api/settings/connection', { topic, server, token, removeToken, clickUrl });
    token = '';
    sent = true;
    arrived = null;
    void taska.refresh();
  }
  async function copy() {
    // The clipboard is only available on https, so there is an older way for http.
    try {
      await navigator.clipboard.writeText(topic);
    } catch {
      const field = document.querySelector<HTMLInputElement>('#topic');
      field?.select();
      if (!document.execCommand('copy')) return;
    }
    copied = true;
    setTimeout(() => { copied = false; }, 2000);
  }
  async function disconnect() {
    await taska.attempt(() => settings.save('/api/settings/connection/remove'));
    taska.back();
  }
</script>

{#if sent && arrived === null}
  <p>ntfy has accepted the message. Is it on your phone?</p>
  <button class="btn go wide" onclick={() => { arrived = true; taska.back(); }}>Yes, it arrived</button>
  <button class="btn quiet" onclick={() => { arrived = false; }}>No, I see nothing</button>
{:else if arrived === false}
  <ul class="steps">
    <li><span>Is the topic in the ntfy app exactly <code>{topic}</code>?</span></li>
    <li><span>Does the app use the same server, <code>{server}</code>?</span></li>
    <li><span>Are notifications for ntfy allowed in the settings of your phone?</span></li>
    {#if !publicServer}<li><span>For an iPhone, your own ntfy server needs the setting <code>upstream-base-url: https://ntfy.sh</code>. Without it, messages can arrive hours late.</span></li>{/if}
  </ul>
  <button class="btn go wide" onclick={() => { sent = false; arrived = null; }}>Check and send again</button>
{:else}
  <Form {save} label="Save and send a test" busyLabel="Sending…" wide>
    {#snippet children(wrong)}
      {#if connection?.error}<p class="err">The last message was not sent. {connection.error}</p>{/if}
      <p class="help">Install the free <a href="https://ntfy.sh" target="_blank" rel="noreferrer">ntfy</a> app on your phone and subscribe to this topic.</p>
      <Field label="Topic" id="topic" names={['topic']} {wrong}>
        {#snippet children(marks)}
          <div class="with">
            <input class="t" id="topic" name="topic" maxlength="64" autocapitalize="none" spellcheck="false" bind:value={topic} {...marks('topic')} />
            <button type="button" class="btn quiet" onclick={copy}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
          {#if publicServer}<p class="help">Anyone who knows it can read along, so keep it long and random.</p>{/if}
        {/snippet}
      </Field>
      <details open={advanced || !!(wrong && ['server', 'token', 'clickUrl'].includes(wrong.field ?? '')) || undefined}>
        <summary>Own server, token and address</summary>
        <div>
          <Field label="Server" id="server" names={['server']} {wrong}>
            {#snippet children(marks)}<input class="t" id="server" name="server" type="url" inputmode="url" autocapitalize="none" spellcheck="false" bind:value={server} {...marks('server')} />{/snippet}
          </Field>
          <Field label="Access token" id="token" names={['token']} {wrong}>
            {#snippet children(marks)}
              <input class="t" id="token" name="token" type="password" autocomplete="off" placeholder={connection?.hasToken && sameServer && !removeToken ? 'Set, and kept as it is' : 'Not set'} bind:value={token} {...marks('token')} />
              {#if connection?.hasToken && sameServer}<label class="help"><input type="checkbox" bind:checked={removeToken} /> Remove the token</label>{/if}
            {/snippet}
          </Field>
          <Field label="Address that opens Taska on your phone" id="clickUrl" names={['clickUrl']} {wrong}>
            {#snippet children(marks)}<input class="t" id="clickUrl" name="clickUrl" type="url" inputmode="url" autocapitalize="none" spellcheck="false" placeholder="http://192.168.1.10:8275" bind:value={clickUrl} {...marks('clickUrl')} />{/snippet}
          </Field>
        </div>
      </details>
    {/snippet}
  </Form>
  {#if connection}<button class="btn quiet" onclick={disconnect}>Stop using ntfy</button>{/if}
{/if}
