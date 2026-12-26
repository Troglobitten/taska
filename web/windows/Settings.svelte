<script lang="ts">
  import type { SettingsPage } from '../../shared/api.ts';
  import Icon from '../lib/Icon.svelte';
  import Loading from '../lib/Loading.svelte';
  import { plural } from '../lib/look.ts';
  import { backupAge, settings } from '../lib/settings.svelte.ts';
  import { taska, type Win } from '../lib/taska.svelte.ts';

  const messageText = ({ messages, connection }: SettingsPage) =>
    !connection ? 'Not connected' : !messages.daily || !messages.days.some(Boolean) ? 'No daily message' : `${messages.days.every(Boolean) ? 'Daily' : 'Some days'} at ${messages.dailyTime}`;
  const rows = (page: SettingsPage): [Win, string, string][] => [
    [{ kind: 'messages' }, 'Phone messages', messageText(page)],
    [{ kind: 'backups' }, 'Backups', backupAge(page.backups.last)],
    [{ kind: 'account' }, 'Password and devices', plural(page.devices.length, 'device')],
    [{ kind: 'more' }, 'Trash, export and more', ''],
  ];
</script>

<Loading load={settings.load}>
  {#snippet children(page)}
    <div class="items">
      {#each rows(settings.page ?? page) as [win, label, value] (label)}
        <button class="item" onclick={() => taska.next(win)}><span>{label}</span><em>{value}</em><Icon name="next" size={18} /></button>
      {/each}
    </div>
  {/snippet}
</Loading>
