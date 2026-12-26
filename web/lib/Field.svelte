<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Wrong } from './Form.svelte';

  type Marks = { 'aria-invalid'?: true; 'aria-describedby'?: string };
  let { label, id, names, wrong, children }: {
    label: string;
    id: string;
    /** The names of the inputs inside, to show what is wrong with one of them. */
    names: string[];
    wrong: Wrong;
    children: Snippet<[(name: string) => Marks]>;
  } = $props();

  const mine = $derived(wrong?.field && names.includes(wrong.field) ? wrong : null);
  const marks = (name: string): Marks => (mine?.field === name ? { 'aria-invalid': true, 'aria-describedby': `${id}-wrong` } : {});
</script>

<div class="f">
  <label for={id}>{label}</label>
  {@render children(marks)}
  {#if mine}<p class="err" id="{id}-wrong" role="alert">{mine.text}</p>{/if}
</div>
