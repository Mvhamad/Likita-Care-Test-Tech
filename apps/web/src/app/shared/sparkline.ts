import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { Parameter } from '@starter/contracts';
import type { HistoryPoint } from '../core/monitoring.store';

const WIDTH = 300;
const HEIGHT = 24;
const WINDOW_MS = 60_000;
/** Smallest visible range, so sensor noise does not look like a big swing. */
const MIN_SPAN: Record<Parameter, number> = { spo2: 6, temperature: 1.5 };

/** Last minute of one parameter, with an optional dashed threshold line. Gaps (null) break the line. */
@Component({
  selector: 'app-sparkline',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg [attr.viewBox]="'0 0 ' + width + ' ' + height" preserveAspectRatio="none" aria-hidden="true">
      @if (chart().thresholdY !== null) {
        <line x1="0" [attr.x2]="width" [attr.y1]="chart().thresholdY" [attr.y2]="chart().thresholdY" class="threshold" />
      }
      <path [attr.d]="chart().path" [style.stroke]="color()" />
    </svg>
  `,
  styles: `
    :host { display: block; height: ${HEIGHT}px; }
    svg { width: 100%; height: 100%; overflow: visible; }
    path { fill: none; stroke-width: 1.5; vector-effect: non-scaling-stroke; stroke-linejoin: round; }
    .threshold { stroke: var(--color-chart-threshold); stroke-width: 1; stroke-dasharray: 3 3; opacity: 0.6; vector-effect: non-scaling-stroke; }
  `,
})
export class Sparkline {
  readonly history = input.required<HistoryPoint[]>();
  readonly parameter = input.required<Parameter>();
  readonly threshold = input<number | null>(null);
  readonly color = input('currentColor');

  protected readonly width = WIDTH;
  protected readonly height = HEIGHT;

  protected readonly chart = computed(() => {
    const key = this.parameter();
    const points = this.history();
    const threshold = this.threshold();
    const values = points.map((p) => p[key]).filter((v): v is number => v !== null);
    if (threshold !== null) values.push(threshold);
    if (values.length === 0) return { path: '', thresholdY: null };

    let [lo, hi] = [Math.min(...values), Math.max(...values)];
    const pad = Math.max(0, MIN_SPAN[key] - (hi - lo)) / 2;
    [lo, hi] = [lo - pad, hi + pad];
    const y = (v: number) => (HEIGHT - 2 - ((v - lo) / (hi - lo || 1)) * (HEIGHT - 4)).toFixed(1);
    const end = points.at(-1)?.t ?? 0;
    const x = (t: number) => (((t - (end - WINDOW_MS)) / WINDOW_MS) * WIDTH).toFixed(1);

    let path = '';
    let drawing = false;
    for (const p of points) {
      const v = p[key];
      if (v === null) {
        drawing = false;
        continue;
      }
      path += `${drawing ? 'L' : 'M'}${x(p.t)} ${y(v)}`;
      drawing = true;
    }
    return { path, thresholdY: threshold === null ? null : y(threshold) };
  });
}
