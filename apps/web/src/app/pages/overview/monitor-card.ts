import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { Parameter } from '@starter/contracts';
import type { MonitorState } from '../../core/monitoring.store';
import {
  PARAMETER,
  STATUS_LABEL,
  alertTitle,
  bedOf,
  currentValue,
  formatAgo,
  formatDuration,
  formatNumber,
  formatTime,
  formatValue,
  statusOf,
} from '../../core/view';
import { Sparkline } from '../../shared/sparkline';

@Component({
  selector: 'app-monitor-card',
  imports: [RouterLink, Sparkline],
  templateUrl: './monitor-card.html',
  styleUrl: './monitor-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MonitorCard {
  readonly monitor = input.required<MonitorState>();
  readonly now = input.required<number>();

  protected readonly status = computed(() => statusOf(this.monitor()));
  protected readonly statusLabel = computed(() => STATUS_LABEL[this.status()]);
  protected readonly bed = computed(() => bedOf(this.monitor().deviceId));

  protected readonly patientLine = computed(() => {
    const { ageYears, gestationalWeeks } = this.monitor();
    return [ageYears !== null && `${ageYears} ans`, gestationalWeeks !== null && `${gestationalWeeks} SA`]
      .filter(Boolean)
      .join(' · ');
  });

  /** Most severe active alarm, shown in the banner. */
  protected readonly banner = computed(() => {
    const m = this.monitor();
    const [first, ...others] = m.alerts;
    if (!first) return null;
    const more = others.length ? ` (+${others.length})` : '';
    const since = formatDuration(this.now() - first.since);
    return `${alertTitle(first, currentValue(m, first.parameter))} · depuis ${since}${more}`;
  });

  protected readonly tiles = computed(() => {
    const m = this.monitor();
    return (['spo2', 'temperature'] as Parameter[]).map((parameter) => {
      const value = m.running ? currentValue(m, parameter) : null;
      return {
        parameter,
        label: PARAMETER[parameter].label,
        unit: PARAMETER[parameter].unit,
        // "--": no value from a running monitor (probe unplugged); "—": monitor stopped.
        text: value !== null ? formatValue(parameter, value) : m.running ? '--' : '—',
        missing: value === null,
        alarmed: m.alerts.some((a) => a.parameter === parameter && a.severity === 'critical'),
      };
    });
  });

  protected readonly trends = computed(() => {
    const m = this.monitor();
    const alarmOn = (p: Parameter) => m.alerts.find((a) => a.parameter === p && a.threshold !== null);
    const spo2Low = m.thresholds.find((t) => t.parameter === 'spo2' && t.operator === 'lt');
    return (['spo2', 'temperature'] as Parameter[]).map((parameter) => {
      const alarm = alarmOn(parameter);
      return {
        parameter,
        label: parameter === 'spo2' ? 'SpO2' : 'T°',
        // Show the threshold being crossed; for SpO2 always show the low limit.
        threshold: alarm?.threshold ?? (parameter === 'spo2' ? (spo2Low?.value ?? null) : null),
        color: alarm ? 'var(--color-alarm)' : `var(--color-chart-${parameter})`,
      };
    });
  });

  protected readonly footer = computed(() => {
    const m = this.monitor();
    const ago = (t: number | null) => (t === null ? 'jamais reçue' : `il y a ${formatAgo(this.now() - t)}`);
    if (!m.running) {
      const stopped = m.stoppedAt ? `Arrêté à ${formatTime(m.stoppedAt)}` : 'Arrêté';
      return m.receivedAt ? `${stopped} · dernière mesure ${ago(m.receivedAt)}` : stopped;
    }
    if (m.receivedAt === null) return 'En attente de données';
    if (m.spo2 === null || m.temperature === null) {
      return `Dernière SpO2 ${ago(m.spo2At)} · température ${ago(m.temperatureAt)}`;
    }
    return `Dernière donnée ${ago(m.receivedAt)} · séquence ${formatNumber(m.sequence ?? 0)}`;
  });
}
