<script lang="ts">
  import type { Task } from '../../shared/api.ts';

  let { task }: { task: Task } = $props();
  const share = $derived(Math.max(0, Math.min(100, (task.left / task.full) * 100)));
</script>

<div class="slot" aria-hidden="true"><i style:--p="{share}%" style:--n={Math.min(365, task.full)}></i></div>
