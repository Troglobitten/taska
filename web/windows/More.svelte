<script lang="ts">
  import Icon from '../lib/Icon.svelte';
  import { plural } from '../lib/look.ts';
  import { settings } from '../lib/settings.svelte.ts';
  import { taska } from '../lib/taska.svelte.ts';
</script>

<div class="items">
  <button class="item" onclick={() => taska.next({ kind: 'trash' })}><span>Trash</span><em>{plural(taska.home?.trash ?? 0, 'task')}</em><Icon name="next" size={18} /></button>
  <a class="item" href="/api/export" download><span>Export everything</span></a>
  <button class="item" onclick={() => taska.next({ kind: 'import' })}><span>Import</span><Icon name="next" size={18} /></button>
  <button class="item" onclick={() => taska.next({ kind: 'time-zone' })}><span>Time zone</span><em>{settings.page?.timeZone.replaceAll('_', ' ')}</em><Icon name="next" size={18} /></button>
</div>
<p class="help">Taska {taska.home?.version}. <a href="https://github.com/Troglobitten/taska" target="_blank" rel="noreferrer">Source and help</a></p>
