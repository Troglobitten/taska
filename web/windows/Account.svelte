<script lang="ts">
  import type { Device } from '../../shared/api.ts';
  import { amount } from '../../shared/time.ts';
  import { post } from '../lib/api.ts';
  import Icon from '../lib/Icon.svelte';
  import Loading from '../lib/Loading.svelte';
  import { settings } from '../lib/settings.svelte.ts';
  import { taska } from '../lib/taska.svelte.ts';

  let wrong = $state('');
  async function signOut({ id, current }: Device) {
    wrong = '';
    try {
      if (!current) return void (await settings.save(`/api/devices/${id}/sign-out`));
      await post('/api/sign-out');
      location.reload();
    } catch (error) {
      if (!taska.signedOut(error)) wrong = (error as Error).message;
    }
  }
</script>

<Loading load={settings.load}>
  {#snippet children(page)}
    <ul class="items">
      {#each (settings.page ?? page).devices as device (device.id)}
        <li class="item">
          <span>{device.name}</span><em>{device.current ? 'This device' : device.usedAgo ? `${amount(device.usedAgo)} ago` : 'Today'}</em>
          <button class="btn quiet end" aria-label="Sign out {device.current ? 'this device' : device.name}" onclick={() => signOut(device)}>Sign out</button>
        </li>
      {/each}
      <li><button class="item" onclick={() => taska.next({ kind: 'password' })}><span>Change password</span><Icon name="next" size={18} /></button></li>
    </ul>
    {#if wrong}<p class="err" role="alert">{wrong}</p>{/if}
  {/snippet}
</Loading>
