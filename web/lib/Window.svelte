<script lang="ts">
  import { onMount, tick, type Component } from 'svelte';
  import Icon from './Icon.svelte';
  import { taska, type Win } from './taska.svelte.ts';

  let { win, content: Content, title }: { win: Win; content: Component<any>; title: string } = $props();

  let dialog: HTMLDialogElement;
  let heading: HTMLHeadingElement | undefined = $state();
  let pressedOutside = false;
  const canGoBack = $derived(taska.windows.length > 1);

  onMount(() => {
    dialog.showModal();
    return () => dialog.close();
  });

  // A thin line above the buttons shows that there is more to scroll to.
  let more = $state(false);
  // The browser may still report a scroll when the window is already gone.
  const measure = () => { if (dialog) more = dialog.scrollHeight - dialog.scrollTop - dialog.clientHeight > 8; };
  const watchSize = (box: HTMLElement) => {
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  };

  // The second half of a double click must not press something in a window that just appeared.
  let fresh = $state(true);
  $effect(() => {
    void win;
    fresh = true;
    dialog.scrollTop = 0;
    void tick().then(() => (dialog.querySelector<HTMLElement>('[data-first]') ?? heading)?.focus());
    const timer = setTimeout(() => { fresh = false; }, 300);
    return () => clearTimeout(timer);
  });

  function outside(event: MouseEvent): boolean {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom);
  }
  // A click beside a form never closes it, so what you typed isn't lost by accident.
  const click = (event: MouseEvent) => { if (!fresh && pressedOutside && outside(event) && !dialog.querySelector('form')) taska.dismiss(); };
  const keepTyping = () => { taska.leaving = null; heading?.focus(); };
  const cancel = (event: Event) => {
    event.preventDefault();
    if (taska.leaving) keepTyping();
    else taska.back();
  };
  // Handled here, because a browser closes the window anyway when you press Escape twice.
  const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing) cancel(event); };
  function closed() {
    if (taska.typed && taska.windows.length) {
      dialog.showModal();
      taska.back();
    } else taska.close();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events (Escape does the same) -->
<dialog bind:this={dialog} class={{ more }} onscroll={measure} aria-labelledby="window-title" onpointerdown={(event) => { pressedOutside = outside(event); }} onclick={click} onkeydown={key} oncancel={cancel} onclose={closed}>
  <div class={['box', fresh && 'fresh']} {@attach watchSize}>
    <div class="bar">
      {#if canGoBack}<button type="button" class="ico back" aria-label="Back" onclick={taska.back}><Icon name="back" /></button>{/if}
      <h1 id="window-title" tabindex="-1" bind:this={heading}>{title}</h1>
      <button type="button" class="ico" aria-label="Close" onclick={taska.dismiss}><Icon name="cross" /></button>
    </div>
    {#key win}<Content {win} />{/key}
    {#if taska.leaving}
      <div class="ask" role="alertdialog" aria-labelledby="ask">
        <p id="ask">Throw away what you typed?</p>
        <div class="foot">
          <button type="button" class="btn quiet start" onclick={taska.leaving}>Throw away</button>
          <button type="button" class="btn go" onclick={keepTyping} {@attach (button: HTMLElement) => button.focus()}>Keep typing</button>
        </div>
      </div>
    {/if}
  </div>
</dialog>
