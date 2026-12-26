<script lang="ts">
  import Form from '../lib/Form.svelte';
  import { Failure } from '../lib/api.ts';
  import { dateText, plural } from '../lib/look.ts';
  import { settings } from '../lib/settings.svelte.ts';
  import { taska } from '../lib/taska.svelte.ts';

  type File_ = { format?: unknown; tasks?: { deletedAt?: unknown }[]; exportedAt?: unknown };
  let file = $state.raw<File_ | null>(null);
  let wrong = $state('');

  async function pick(input: HTMLInputElement) {
    file = null;
    wrong = '';
    const picked = input.files?.[0];
    if (!picked) return;
    try {
      const content = JSON.parse(await picked.text()) as File_;
      if (content?.format !== 'taska' || !Array.isArray(content.tasks)) throw new Error();
      file = content;
    } catch {
      wrong = 'This is not a file exported by Taska.';
    }
  }
  const date = $derived(typeof file?.exportedAt === 'string' ? ` from ${dateText(file.exportedAt.slice(0, 10))}` : '');

  async function save() {
    if (!file) throw new Failure('refused', 'Pick a file first.');
    await taska.change('/api/import', file, () => null);
    settings.page = null;
    taska.close();
    taska.note('Imported. The backup from just before is kept.');
  }
</script>

{#snippet chooser()}
  <div class="f"><label for="file">A file you exported from Taska</label><input class="t" type="file" id="file" accept=".json,application/json" data-first onchange={({ currentTarget }) => pick(currentTarget)} /></div>
{/snippet}

{#if file}
  <Form {save} label="Replace everything" busyLabel="Importing…">
    {#snippet children()}
      {@render chooser()}
      <p>This file{date} has {plural(file?.tasks?.length ?? 0, 'task')}. It replaces everything you have now ({plural((taska.home?.tasks.length ?? 0) + (taska.home?.trash ?? 0), 'task')}). Taska makes a backup first.</p>
    {/snippet}
  </Form>
{:else}
  {@render chooser()}
  {#if wrong}<p class="err" role="alert">{wrong}</p>{/if}
{/if}
