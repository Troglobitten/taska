<script lang="ts">
  import Field from './lib/Field.svelte';
  import Form from './lib/Form.svelte';
  import { post } from './lib/api.ts';
  import { taska } from './lib/taska.svelte.ts';

  let password = $state('');
  async function save() {
    await post('/api/sign-in', { password });
    await taska.start();
  }
</script>

<div class="door">
  <h1 class="logo">taska</h1>
  <Form {save} label="Sign in" wide>
    {#snippet children(wrong)}
      {#if taska.reason}<p>{taska.reason}</p>{/if}
      <input class="vh" name="username" value="taska" autocomplete="username" tabindex="-1" aria-hidden="true" readonly />
      <Field label="Password" id="password" names={['password']} {wrong}>
        {#snippet children(marks)}<input class="t" id="password" name="password" type="password" bind:value={password} autocomplete="current-password" {@attach (input: HTMLElement) => input.focus()} {...marks('password')} />{/snippet}
      </Field>
    {/snippet}
  </Form>
</div>
