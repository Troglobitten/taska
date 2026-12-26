<script lang="ts" module>
  const SHAPES = {
    cross: 'M6 6l12 12M18 6L6 18',
    back: 'M15 5l-7 7 7 7',
    next: 'M9 5l7 7-7 7',
    pen: 'M4 20l1-4L16 5l3 3L8 19z',
    plus: 'M12 5v14M5 12h14',
    cards: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
    rows: 'M4 6h16M4 12h16M4 18h16',
    settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 9.5v-5M9 19.5v-5',
    info: 'M12 11v6M12 7.5v.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  };
</script>

<script lang="ts">
  let { name, size = 22 }: { name: keyof typeof SHAPES; size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path d={SHAPES[name]} /></svg>
