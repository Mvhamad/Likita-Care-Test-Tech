import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  model,
  signal,
} from '@angular/core';
import type { Parameter } from '@starter/contracts';
import type { Stats } from '../../core/history';
import type { HistoryPoint } from '../../core/monitoring.store';
import { PARAMETER, formatClock, formatSpan, formatThreshold, formatTime, formatValue } from '../../core/view';

export interface ChartThresholds {
  lt: number | null;
  gt: number | null;
}

/** One alarm drawn on the chart: a shaded column from start to end. */
export interface AlarmBand {
  start: number;
  end: number;
  /** "Alarme n° 1" */
  number: number;
  acknowledged: boolean;
}

const HEIGHT = 240;
const PAD = { left: 44, right: 10, top: 10, bottom: 28 };
/** Axis range always shown, widened if the data or a threshold goes beyond it. */
const BASE_DOMAIN: Record<Parameter, [number, number]> = { spo2: [80, 100], temperature: [34, 40] };
const DOMAIN_STEP: Record<Parameter, number> = { spo2: 5, temperature: 0.5 };
/** Physiological normal range, shaded green with "Zone normale" (none for SpO2, as in the mockups). */
const NORMAL_RANGE: Partial<Record<Parameter, [number, number]>> = { temperature: [36.5, 37.5] };

@Component({
  selector: 'app-vital-chart',
  templateUrl: './vital-chart.html',
  styleUrl: './vital-chart.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VitalChart {
  readonly parameter = input.required<Parameter>();
  readonly points = input.required<HistoryPoint[]>();
  readonly from = input.required<number>();
  readonly to = input.required<number>();
  /** Thresholds drawn on the chart: the draft ones while editing (preview). */
  readonly thresholds = input.required<ChartThresholds>();
  /** Thresholds applied on the monitor, for the status badge. */
  readonly applied = input.required<ChartThresholds>();
  readonly alarms = input<AlarmBand[]>([]);
  readonly current = input<number | null>(null);
  readonly stats = input<Stats | null>(null);
  readonly periodLabel = input('15 min');
  readonly live = input(true);
  readonly showMarkers = input(true);
  readonly showNormal = input(true);
  readonly alarmed = input(false);
  /** Time under the mouse, shared by every chart of the page. */
  readonly hover = model<number | null>(null);

  protected readonly height = HEIGHT;
  protected readonly pad = PAD;
  protected readonly width = signal(800);

  protected readonly label = computed(() => PARAMETER[this.parameter()].label);
  protected readonly unit = computed(() => PARAMETER[this.parameter()].unit);

  protected readonly currentText = computed(() => {
    const v = this.current();
    return v === null ? '--' : formatValue(this.parameter(), v);
  });

  protected readonly status = computed(() => {
    const v = this.current();
    const { lt, gt } = this.applied();
    if (v === null) return { tone: 'none', label: 'Pas de donnée' };
    if (lt !== null && v < lt) return { tone: 'alarm', label: 'Sous le seuil' };
    if (gt !== null && v > gt) return { tone: 'alarm', label: 'Au-dessus du seuil' };
    return { tone: 'ok', label: 'Dans les seuils' };
  });

  protected readonly statItems = computed(() => {
    const s = this.stats();
    const p = this.parameter();
    const show = (v: number | null | undefined) => (v == null ? '—' : `${formatValue(p, v)} ${this.unit()}`);
    return [
      { label: `Min ${this.periodLabel()}`, value: show(s?.min) },
      { label: 'Max', value: show(s?.max) },
      { label: 'Moyenne', value: show(s?.avg) },
      { label: p === 'spo2' ? 'Temps sous seuil' : 'Temps hors seuils', value: formatSpan(s?.outsideMs ?? 0) },
    ];
  });

  private readonly visible = computed(() => {
    const [from, to] = [this.from(), this.to()];
    return this.points().filter((p) => p.t >= from && p.t <= to);
  });

  protected readonly geometry = computed(() => {
    const p = this.parameter();
    const [from, to] = [this.from(), this.to()];
    const plotW = Math.max(10, this.width() - PAD.left - PAD.right);
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    const values = this.visible()
      .map((pt) => pt[p])
      .filter((v): v is number => v !== null);
    const { lt, gt } = this.thresholds();
    for (const v of [lt, gt]) if (v !== null) values.push(v);
    const step = DOMAIN_STEP[p];
    const lo = Math.min(BASE_DOMAIN[p][0], Math.floor(Math.min(...values) / step) * step);
    const hi = Math.max(BASE_DOMAIN[p][1], Math.ceil(Math.max(...values) / step) * step);
    const x = (t: number) => PAD.left + ((t - from) / (to - from)) * plotW;
    const y = (v: number) => PAD.top + ((hi - v) / (hi - lo)) * plotH;
    const bottom = PAD.top + plotH;
    const right = PAD.left + plotW;

    // Line, broken where a value is missing or the monitor sent nothing for a while.
    const gapMs = Math.max(5000, (to - from) / 120);
    let path = '';
    let prev: number | null = null;
    let last: { x: number; y: number } | null = null;
    for (const pt of this.visible()) {
      const v = pt[p];
      if (v === null) {
        prev = null;
        continue;
      }
      path += `${prev !== null && pt.t - prev < gapMs ? 'L' : 'M'}${x(pt.t).toFixed(1)} ${y(v).toFixed(1)}`;
      prev = pt.t;
      last = { x: x(pt.t), y: y(v) };
    }

    const zones: { y: number; h: number; tone: 'out' | 'normal' }[] = [];
    if (lt !== null) zones.push({ y: y(lt), h: bottom - y(lt), tone: 'out' });
    if (gt !== null) zones.push({ y: PAD.top, h: y(gt) - PAD.top, tone: 'out' });
    const normal = NORMAL_RANGE[p];
    if (normal) zones.push({ y: y(normal[1]), h: y(normal[0]) - y(normal[1]), tone: 'normal' });

    const markers = this.alarms()
      .filter((a) => a.end >= from && a.start <= to)
      .map((a) => {
        const x1 = x(Math.max(a.start, from));
        return { x: x1, w: Math.max(2, x(Math.min(a.end, to)) - x1), startsInside: a.start >= from };
      });

    const decimals = p === 'spo2' ? 0 : 1;
    const yTicks = [0, 1, 2, 3, 4].map((i) => {
      const v = lo + ((hi - lo) * i) / 4;
      return { y: y(v), label: v.toLocaleString('fr-FR', { maximumFractionDigits: decimals }) };
    });
    const showSeconds = to - from <= 120_000;
    const xTicks = [0, 1, 2, 3, 4, 5].map((i) => {
      const t = from + ((to - from) * i) / 5;
      const label = i === 5 && this.live() ? 'maintenant' : showSeconds ? formatClock(t) : formatTime(t);
      return { x: x(t), label, anchor: i === 0 ? 'start' : i === 5 ? 'end' : 'middle' };
    });

    return {
      x,
      y,
      bottom,
      right,
      path,
      last,
      zones,
      markers,
      yTicks,
      xTicks,
      thresholdYs: [lt, gt].filter((v): v is number => v !== null).map(y),
    };
  });

  /** Crosshair and tooltip for the time under the mouse. */
  protected readonly tooltip = computed(() => {
    const t = this.hover();
    const g = this.geometry();
    if (t === null || t < this.from() || t > this.to()) return null;
    const p = this.parameter();
    let nearest: HistoryPoint | null = null;
    for (const pt of this.visible()) {
      if (pt[p] !== null && (!nearest || Math.abs(pt.t - t) < Math.abs(nearest.t - t))) nearest = pt;
    }
    const crossX = g.x(t);
    if (!nearest || Math.abs(nearest.t - t) > 10_000) return { crossX, point: null, lines: [] };
    const value = nearest[p]!;
    const alarm = this.alarms().find((a) => nearest!.t >= a.start && nearest!.t <= a.end);
    const { lt, gt } = this.applied();
    const limit = lt !== null && (gt === null || value < (lt + gt) / 2) ? `< ${formatThreshold(p, lt)}` : gt !== null ? `> ${formatThreshold(p, gt)}` : '';
    const lines = [
      formatClock(nearest.t),
      `${this.label()} ${formatValue(p, value)} ${this.unit()}${alarm && limit ? ` · seuil ${limit}` : ''}`,
    ];
    if (alarm) lines.push(`Alarme n° ${alarm.number} (${alarm.acknowledged ? 'acquittée' : 'non acquittée'})`);
    return { crossX, point: { x: g.x(nearest.t), y: g.y(value) }, lines };
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const observer = new ResizeObserver(([entry]) => this.width.set(entry.contentRect.width));
      observer.observe(host.querySelector('.plot')!);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected onMove(event: MouseEvent): void {
    const svg = event.currentTarget as SVGElement;
    const px = event.clientX - svg.getBoundingClientRect().left;
    const plotW = this.width() - PAD.left - PAD.right;
    const ratio = (px - PAD.left) / plotW;
    this.hover.set(ratio < 0 || ratio > 1 ? null : this.from() + ratio * (this.to() - this.from()));
  }
}
