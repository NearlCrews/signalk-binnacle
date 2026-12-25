import { mount, unmount } from 'svelte';
import { expect, it, vi } from 'vitest';
import TOKENS_CSS from '../../styles/tokens.css?raw';
import TrendChart from './TrendChart.svelte';

it('sizes uPlot axes with the numeric font and themes the live cursor', async () => {
  const root = document.documentElement;
  const previousSize = root.style.fontSize;
  const previousTheme = root.dataset.theme;
  const sheet = document.createElement('style');
  sheet.textContent = TOKENS_CSS;
  document.head.append(sheet);
  root.style.fontSize = '16px';
  root.dataset.theme = 'day';
  const target = document.createElement('div');
  target.style.width = '390px';
  document.body.append(target);
  const fonts = new Set<string>();
  const draw = vi
    .spyOn(CanvasRenderingContext2D.prototype, 'fillText')
    .mockImplementation(function (this: CanvasRenderingContext2D) {
      fonts.add(this.font);
    });
  const chart = mount(TrendChart, {
    target,
    props: { times: [1, 2, 3], values: [1, 2, 4], theme: 'day' },
  });
  try {
    const usesMono = (size: number) =>
      [...fonts].some(
        (font) =>
          font.includes(`${Math.round(size * devicePixelRatio)}px`) &&
          font.includes('JetBrains Mono'),
      );
    await expect.poll(() => usesMono(12)).toBe(true);
    root.dataset.theme = 'night-red';
    root.style.fontSize = '32px';
    await expect.poll(() => usesMono(26)).toBe(true);
    const cursor = target.querySelector('.u-cursor-x');
    if (!cursor?.parentElement) throw new Error('missing trend chart cursor');
    expect(getComputedStyle(cursor).borderRightColor).toBe(
      getComputedStyle(cursor.parentElement).color,
    );
    expect(target.querySelectorAll('.uplot')).toHaveLength(1);
  } finally {
    draw.mockRestore();
    await unmount(chart);
    root.style.fontSize = previousSize;
    if (previousTheme === undefined) delete root.dataset.theme;
    else root.dataset.theme = previousTheme;
    target.remove();
    sheet.remove();
  }
});
