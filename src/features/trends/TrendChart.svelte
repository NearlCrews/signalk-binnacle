<script lang="ts">
import { untrack } from 'svelte';
import uPlot, { type AlignedData } from 'uplot';
import { sameJsonValue } from '$shared/lib';
import type { Theme } from '$shared/ui';
import 'uplot/dist/uPlot.min.css';

interface Props {
  times: readonly number[];
  values: ReadonlyArray<number | null>;
  theme: Theme;
  onHoverIndex?: (index: number | undefined) => void;
}

const { times, values, theme, onHoverIndex }: Props = $props();

const FALLBACK_WIDTH = 280;

let host: HTMLDivElement | undefined = $state();
let height = $state(0);
let chart = $state.raw<uPlot | undefined>();

// Read live rather than resolved once at build: uPlot re-invokes the stroke callbacks below on
// every redraw, which is what recolors an existing chart when the theme changes. Caching the value
// would leave a night-red chart drawn in day colors until it was rebuilt.
function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'currentColor';
}

function makeChart(el: HTMLDivElement, width: number, height: number): uPlot {
  // uPlot parses integer pixel fonts and caches them at construction. The host is sized
  // in em, so its height binding also catches text scaling without a width change.
  const axisPx = Math.ceil(Number.parseFloat(getComputedStyle(el).fontSize));
  const axis: uPlot.Axis = {
    font: `${axisPx}px ${cssVar('--font-mono')}`,
    stroke: () => cssVar('--text-muted'),
    grid: { stroke: () => cssVar('--border'), width: 1 },
    ticks: { stroke: () => cssVar('--border'), width: 1 },
  };
  return new uPlot(
    {
      width,
      height,
      scales: { x: { time: true } },
      series: [
        {},
        {
          stroke: () => cssVar('--accent'),
          width: 2,
          spanGaps: false,
          points: { show: false },
        },
      ],
      axes: [
        { ...axis, space: 6 * axisPx, size: 4 * axisPx },
        { ...axis, space: 2.5 * axisPx, size: Math.ceil(4.5 * axisPx) },
      ],
      legend: { show: false },
      cursor: { show: true, points: { show: true } },
      hooks: {
        setCursor: [
          (plot) => {
            onHoverIndex?.(plot.cursor.idx ?? undefined);
          },
        ],
      },
    },
    [times as number[], values as (number | null)[]] as AlignedData,
    el,
  );
}

$effect(() => {
  const el = host;
  const chartHeight = height;
  if (!el || !chartHeight) return;
  // Data changes are handled by setData below. Keep them out of this lifecycle effect so a new
  // recorder sample updates the existing canvas instead of destroying and rebuilding uPlot.
  chart = untrack(() => makeChart(el, el.clientWidth || FALLBACK_WIDTH, chartHeight));
  const resize = new ResizeObserver(() => {
    if (chart && el.clientWidth > 0) {
      chart.setSize({ width: el.clientWidth, height: chartHeight });
    }
  });
  resize.observe(el);
  return () => {
    resize.disconnect();
    chart?.destroy();
    chart = undefined;
  };
});

// The series arrays are rebuilt (mapped through the unit conversion) whenever anything upstream
// recomputes, so identity alone cannot tell a real new sample from the same data in a new array.
// uPlot redraws on every setData, so compare the values and skip the redundant ones.
let drawnTimes: readonly number[] | undefined;
let drawnValues: readonly (number | null)[] | undefined;
$effect(() => {
  const plot = chart;
  if (!plot) return;
  if (sameJsonValue(drawnTimes, times) && sameJsonValue(drawnValues, values)) return;
  // Recorded only alongside a real setData, so a change that lands between a teardown and the next
  // construction cannot mark itself drawn against a chart that never received it.
  drawnTimes = times;
  drawnValues = values;
  plot.setData([times as number[], values as (number | null)[]] as AlignedData);
});

$effect(() => {
  void theme;
  chart?.redraw(false, true);
});
</script>

<div class="trend-chart" bind:this={host} bind:clientHeight={height}></div>

<style>
.trend-chart {
  min-inline-size: 0;
  inline-size: 100%;
  font-size: var(--text-xs);
  block-size: 10em;
  overflow: hidden;
}
.trend-chart :global(.u-wrap) {
  max-inline-size: 100%;
  color: var(--text-muted);
}
/* Override uPlot's blue-gray crosshairs on both axes, including night-red. */
.trend-chart :global(.u-wrap .u-cursor-x),
.trend-chart :global(.u-wrap .u-cursor-y) {
  border-color: var(--text-muted);
}
.trend-chart :global(.u-select) {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
</style>
