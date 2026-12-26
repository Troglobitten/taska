<script lang="ts">
  import Loading from '../lib/Loading.svelte';
  import { settings } from '../lib/settings.svelte.ts';
  import ConnectionForm from './ConnectionForm.svelte';
</script>

<Loading load={settings.load}>
  {#snippet children(page)}<ConnectionForm {page} />{/snippet}
</Loading>
