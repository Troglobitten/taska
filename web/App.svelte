<script lang="ts">
  import Cards from './lib/Cards.svelte';
  import Icon from './lib/Icon.svelte';
  import { taska } from './lib/taska.svelte.ts';
  import Window from './lib/Window.svelte';
  import SignIn from './SignIn.svelte';
  import Welcome from './Welcome.svelte';
  import { windows } from './windows/index.ts';

  void taska.start();

  // Look again when you come back, and once a minute, but never under your finger.
  const refresh = () => { if (document.visibilityState === 'visible') void taska.refresh(); };
  $effect(() => {
    const timer = setInterval(refresh, 60_000);
    return () => clearInterval(timer);
  });

  const win = $derived(taska.windows.at(-1));
  const current = $derived(win && windows[win.kind]);
  const title = $derived(win && current ? current.title(win) : null);
  // Deleted on another device while its window was open.
  $effect(() => { if (win && title === null) { taska.close(); taska.note('This was deleted on another device.'); } });

  function key(event: KeyboardEvent) {
    if (event.key.toLowerCase() !== 'z' || !(event.ctrlKey || event.metaKey) || event.shiftKey || (event.target as HTMLElement).matches('input, textarea, select')) return;
    event.preventDefault();
    void taska.undo();
  }

  const NOTICE = { backup: 'backups', 'second-backup': 'backups', messages: 'connection' } as const;
</script>

<svelte:document onvisibilitychange={refresh} />
<svelte:window
  onfocus={refresh}
  ononline={refresh}
  onpointerdown={() => { taska.pressing = true; }}
  onpointerup={() => { taska.pressing = false; }}
  onpointercancel={() => { taska.pressing = false; }}
  onpopstate={() => taska.travelled()}
  onkeydown={key}
  onbeforeunload={(event) => { if (taska.typed || taska.unsaved) event.preventDefault(); }}
/>

{#if taska.stage === 'ready' && taska.home}
  <div class="app">
    <div class="page">
      <header>
        <h1 class="logo">taska</h1>
        <div class="seg" role="group" aria-label="Show cards">
          <button aria-pressed={taska.view === 'time'} aria-label="By time" onclick={() => taska.look('time')}><span>{'By '}</span>time</button>
          <button aria-pressed={taska.view === 'group'} aria-label="By group" onclick={() => taska.look('group')}><span>{'By '}</span>group</button>
        </div>
        <button class="ico" onclick={() => taska.toggleRows()} aria-label={taska.rows ? 'Show as cards' : 'Show as list'} title={taska.rows ? 'Show as cards' : 'Show as list'}><Icon name={taska.rows ? 'cards' : 'rows'} /></button>
        <button class="ico" onclick={() => taska.open({ kind: 'settings' })} aria-label="Settings" title="Settings"><Icon name="settings" /></button>
        <button class="btn go add" onclick={() => taska.open({ kind: 'add' })} aria-label="Add a task"><Icon name="plus" size={20} /><span>Add</span></button>
      </header>
      {#if taska.oldSince || taska.home.notices.length}
        <div class="notices">
          {#if taska.oldSince}
            <p class="notice" role="status"><Icon name="info" size={20} /><span>No connection with Taska. This is how it was at {taska.oldSince}.</span></p>
          {/if}
          {#each taska.home.notices as { id, text } (id)}
            <button class="notice" onclick={() => taska.open({ kind: 'settings' }, { kind: NOTICE[id] })}><Icon name="info" size={20} /><span>{text}</span><Icon name="next" size={18} /></button>
          {/each}
        </div>
      {/if}
      <main class={[taska.resting && 'resting']} tabindex="-1"><Cards home={taska.home} /></main>
    </div>
  </div>
  {#if win && current && title !== null}<Window {win} {title} content={current.content} />{/if}
{:else if taska.stage === 'setup'}
  <Welcome />
{:else if taska.stage === 'sign-in'}
  <SignIn />
{:else if taska.stage === 'loading'}
  <div class="door patient"><div class="logo">taska</div></div>
{:else if taska.stage === 'unreachable'}
  <div class="door"><h1 class="logo">taska</h1><div class="plain"><p>There is no connection with Taska right now.</p><button class="btn go wide" onclick={() => taska.start()}>Try again</button></div></div>
{/if}

{#if taska.toast}
  <div class="toast"><span>{taska.toast.text}</span>{#if taska.toast.action}<button onclick={() => void taska.toast?.action?.run()} aria-keyshortcuts={taska.toast.action.label === 'Undo' ? 'Control+Z' : undefined}>{taska.toast.action.label}</button>{/if}</div>
{/if}
<div class="vh" role="status">{taska.spoken}</div>
