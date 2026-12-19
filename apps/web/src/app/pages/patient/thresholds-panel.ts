import { ChangeDetectionStrategy, Component, computed, input, model, output } from '@angular/core';
import type { Operator, Parameter, Threshold } from '@starter/contracts';
import { formatNumber, formatThreshold } from '../../core/view';

export type ThresholdKey = 'spo2:lt' | 'temperature:lt' | 'temperature:gt';
/** Value of each threshold; null = no threshold. */
export type ThresholdDraft = Record<ThresholdKey, number | null>;

const ROWS: { key: ThresholdKey; label: string; min: number; max: number; step: number }[] = [
  { key: 'spo2:lt', label: 'SpO2 · alarme si <', min: 80, max: 100, step: 1 },
  { key: 'temperature:lt', label: 'Température · alarme si <', min: 34, max: 40, step: 0.1 },
  { key: 'temperature:gt', label: 'Température · alarme si >', min: 34, max: 40, step: 0.1 },
];

export function parseKey(key: ThresholdKey): [Parameter, Operator] {
  return key.split(':') as [Parameter, Operator];
}

export function draftFrom(thresholds: Threshold[]): ThresholdDraft {
  const value = (key: ThresholdKey) => {
    const [parameter, operator] = parseKey(key);
    return thresholds.find((t) => t.parameter === parameter && t.operator === operator)?.value ?? null;
  };
  return { 'spo2:lt': value('spo2:lt'), 'temperature:lt': value('temperature:lt'), 'temperature:gt': value('temperature:gt') };
}

export function changedKeys(draft: ThresholdDraft, applied: ThresholdDraft): ThresholdKey[] {
  return ROWS.map((r) => r.key).filter((k) => draft[k] !== applied[k]);
}

/** Alarm thresholds editor: changes are a preview on the charts until "Appliquer". */
@Component({
  selector: 'app-thresholds-panel',
  templateUrl: './thresholds-panel.html',
  styleUrl: './thresholds-panel.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ThresholdsPanel {
  readonly applied = input.required<ThresholdDraft>();
  readonly draft = model.required<ThresholdDraft>();
  readonly busy = input(false);
  readonly error = input<string | null>(null);
  readonly apply = output<void>();

  protected readonly dirty = computed(() => changedKeys(this.draft(), this.applied()).length > 0);

  protected readonly invalid = computed(() => {
    const d = this.draft();
    const [lo, hi] = [d['temperature:lt'], d['temperature:gt']];
    return lo !== null && hi !== null && lo >= hi ? 'Le seuil bas de température doit être inférieur au seuil haut.' : null;
  });

  protected readonly rows = computed(() => {
    const [draft, applied] = [this.draft(), this.applied()];
    return ROWS.map((row) => {
      const [parameter] = parseKey(row.key);
      const value = draft[row.key];
      const was = applied[row.key];
      const pct = (v: number) => ((v - row.min) / (row.max - row.min)) * 100;
      return {
        ...row,
        id: `threshold-${row.key.replace(':', '-')}`,
        unit: parameter === 'spo2' ? '%' : '°C',
        value,
        text: value === null ? '' : formatNumber(value, parameter === 'spo2' ? 0 : 1),
        fill: value === null ? 0 : pct(value),
        changed: value !== was,
        was: was === null ? 'aucun' : formatThreshold(parameter, was),
        wasPct: was === null ? null : pct(was),
      };
    });
  });

  protected set(key: ThresholdKey, raw: string): void {
    const row = ROWS.find((r) => r.key === key)!;
    const n = raw.trim() === '' ? null : Number(raw.replace(',', '.'));
    const value =
      n === null || Number.isNaN(n)
        ? null
        : Math.round(Math.min(row.max, Math.max(row.min, n)) / row.step) * row.step;
    this.draft.update((d) => ({ ...d, [key]: value === null ? null : Number(value.toFixed(1)) }));
  }

  protected cancel(): void {
    this.draft.set(this.applied());
  }
}
