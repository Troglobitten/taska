<script lang="ts">
  import Field from '../lib/Field.svelte';
  import Form from '../lib/Form.svelte';
  import { settings } from '../lib/settings.svelte.ts';
  import { taska } from '../lib/taska.svelte.ts';

  let current = $state('');
  let password = $state('');
  let visible = $state(false);
  async function save() {
    await settings.save('/api/settings/password', { current, password });
    taska.note('Password changed. Other devices are signed out.');
  }
</script>

<Form {save} saved={() => taska.close()} label="Change">
  {#snippet children(wrong)}
    <input class="vh" name="username" value="taska" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
    <Field label="Current password" id="current" names={['current']} {wrong}>
      {#snippet children(marks)}<input class="t" id="current" name="current" type="password" autocomplete="current-password" data-first bind:value={current} {...marks('current')} />{/snippet}
    </Field>
    <Field label="New password" id="password" names={['password']} {wrong}>
      {#snippet children(marks)}
        <div class="with">
          <input class="t" id="password" name="password" type={visible ? 'text' : 'password'} autocomplete="new-password" bind:value={password} {...marks('password')} />
          <button type="button" class="btn quiet" aria-pressed={visible} onclick={() => { visible = !visible; }}>{visible ? 'Hide' : 'Show'}</button>
        </div>
      {/snippet}
    </Field>
    <p class="help">All other devices are signed out.</p>
  {/snippet}
</Form>
