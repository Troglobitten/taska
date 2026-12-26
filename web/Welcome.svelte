<script lang="ts">
  import Field from './lib/Field.svelte';
  import Form from './lib/Form.svelte';
  import { post } from './lib/api.ts';
  import { taska } from './lib/taska.svelte.ts';

  // The link in the log carries the code behind a #, a part that browsers never send along.
  let code = $state(decodeURIComponent(location.hash.slice(1)));
  let password = $state('');
  let visible = $state(false);
  let timeZone = $state(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const zones = [...new Set([Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf('timeZone'), 'UTC'])].sort();

  async function save() {
    await post('/api/setup', { code, password, timeZone });
    history.replaceState(null, '', '/');
    await taska.start();
  }
</script>

<svelte:head><title>Welcome to Taska</title></svelte:head>
<div class="door">
  <div class="logo">taska</div>
  <Form {save} label="Start" wide>
    {#snippet children(wrong)}
      <p>Welcome. Choose a password for everyone at home.</p>
      <Field label="Code from the server log" id="code" names={['code']} {wrong}>
        {#snippet children(marks)}<input class="t" id="code" name="code" bind:value={code} autocapitalize="characters" autocomplete="one-time-code" spellcheck="false" {...marks('code')} />{/snippet}
      </Field>
      <input class="vh" name="username" value="taska" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
      <Field label="Password" id="password" names={['password']} {wrong}>
        {#snippet children(marks)}
          <div class="with">
            <input class="t" id="password" name="password" type={visible ? 'text' : 'password'} bind:value={password} autocomplete="new-password" {...marks('password')} />
            <button type="button" class="btn quiet" aria-pressed={visible} onclick={() => { visible = !visible; }}>{visible ? 'Hide' : 'Show'}</button>
          </div>
        {/snippet}
      </Field>
      <Field label="Time zone" id="zone" names={['timeZone']} {wrong}>
        {#snippet children(marks)}<select class="t" id="zone" name="timeZone" bind:value={timeZone} {...marks('timeZone')}>{#each zones as zone (zone)}<option value={zone}>{zone.replaceAll('_', ' ')}</option>{/each}</select>{/snippet}
      </Field>
    {/snippet}
  </Form>
</div>
