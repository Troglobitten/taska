/** Draws the icons from one shape: a round of seven days, five still to go. Run it after changing the design. */
import { writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const DAYS = 7;
const LEFT = 5;
const GAP = 13;

function ring(center: number, radius: number, width: number): string {
  const point = (degrees: number) => {
    const angle = ((degrees - 90) * Math.PI) / 180;
    return `${(center + radius * Math.cos(angle)).toFixed(2)} ${(center + radius * Math.sin(angle)).toFixed(2)}`;
  };
  return Array.from({ length: DAYS }, (_, day) => {
    const from = (day * 360) / DAYS + GAP / 2;
    const to = ((day + 1) * 360) / DAYS - GAP / 2;
    return `<path d="M${point(from)}A${radius} ${radius} 0 0 1 ${point(to)}" fill="none" stroke="#fff" stroke-width="${width}"${day < LEFT ? '' : ' stroke-opacity=".35"'}/>`;
  }).join('');
}
const icon = (corner: number, radius: number, width: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="${corner}" fill="#1f766d"/>${ring(256, radius, width)}</svg>\n`;

const target = (name: string) => new URL(`../web/public/${name}`, import.meta.url);
const rounded = icon(116, 138, 58);
writeFileSync(target('icon.svg'), rounded);

const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome' });
// A maskable icon is cut into any shape, so it fills the square and stays within the middle.
for (const [name, svg, size] of [['icon-192.png', rounded, 192], ['icon-512.png', rounded, 512], ['icon-maskable-512.png', icon(0, 112, 48), 512], ['icon-180.png', icon(0, 130, 54), 180]] as const) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>body{margin:0}svg{display:block;width:100vw}</style>${svg}`);
  writeFileSync(target(name), await page.screenshot({ omitBackground: true }));
  await page.close();
}
await browser.close();
