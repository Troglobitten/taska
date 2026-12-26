<script lang="ts">
  import { untrack } from 'svelte';
  import Field from '../lib/Field.svelte';
  import Form from '../lib/Form.svelte';
  import { plural } from '../lib/look.ts';
  import { taska } from '../lib/taska.svelte.ts';

  let { win }: { win: { id: string } } = $props();
  const id = untrack(() => win.id);
  const before = untrack(() => taska.home?.groups.find((group) => group.id === id)?.name ?? '');
  const count = $derived(taska.home?.tasks.filter(({ groupId }) => groupId === id).length ?? 0);
  let name = $state(before);

  async function save() {
    await taska.change(`/api/groups/${id}`, { name }, () => `${before} is now ${name.trim()}`);
  }
  function remove() {
    taska.close();
    void taska.attempt(before, () => taska.change(`/api/groups/${id}/delete`, {}, () => `${before}: group deleted`));
  }
</script>

<Form {save} saved={() => taska.close(() => document.querySelector<HTMLElement>(`[data-group="${id}"]`))} label="Save">
  {#snippet children(wrong)}
    <Field label="Name" id="name" names={['name']} {wrong}>
      {#snippet children(marks)}<input class="t" id="name" name="name" bind:value={name} {...marks('name')} />{/snippet}
    </Field>
  {/snippet}
  {#snippet aside()}<button type="button" class="btn quiet start" onclick={remove}>Delete group, keep {plural(count, 'task')}</button>{/snippet}
</Form>
