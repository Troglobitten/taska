<script lang="ts">
  import Loading from '../lib/Loading.svelte';
  import { backupAge, settings } from '../lib/settings.svelte.ts';

  const SECOND = { off: 'Not set', ok: 'Working', failing: 'Not working' };
</script>

<Loading load={settings.load}>
  {#snippet children({ backups })}
    <div class="items">
      <div class="item"><span>Last good backup</span><em>{backupAge(backups.last)}</em></div>
      <div class="item"><span>Kept</span><em>{backups.count}</em></div>
      <div class="item"><span>Second location</span><em>{SECOND[backups.second]}</em></div>
    </div>
    <p class="help">
      {#if backups.second === 'off'}Without a second location, a broken disk takes the backups with it. You set it on the server, with <code>TASKA_BACKUP_DIR</code>.
      {:else if backups.second === 'failing'}The log of the server says why the second location does not work.
      {:else}Taska makes a backup every day and checks each one.{/if}
    </p>
    <p class="help">On the server they are in <code>{backups.folder}</code>.</p>
  {/snippet}
</Loading>
