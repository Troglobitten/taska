<script lang="ts">
  import Field from '../lib/Field.svelte';
  import Form from '../lib/Form.svelte';
  import Loading from '../lib/Loading.svelte';
  import { settings } from '../lib/settings.svelte.ts';
  import { taska } from '../lib/taska.svelte.ts';

  let timeZone = $state('');
  const load = async () => {
    const page = await settings.load();
    timeZone = page.timeZone;
    return [...new Set([page.timeZone, ...Intl.supportedValuesOf('timeZone'), 'UTC'])].sort();
  };
  async function save() {
    await settings.save('/api/settings/time-zone', { timeZone });
    await taska.refresh();
    taska.typed = false;
    taska.back();
  }
</script>

<Loading {load}>
  {#snippet children(zones)}
    <Form {save} label="Save">
      {#snippet children(wrong)}
        <Field label="Where you live" id="zone" names={['timeZone']} {wrong}>
          {#snippet children(marks)}<select class="t" id="zone" name="timeZone" bind:value={timeZone} {...marks('timeZone')}>{#each zones as zone (zone)}<option value={zone}>{zone.replaceAll('_', ' ')}</option>{/each}</select>{/snippet}
        </Field>
        <p class="help">Taska uses it to know when a new day starts, which is at 03:00, and when to send messages.</p>
      {/snippet}
    </Form>
  {/snippet}
</Loading>
