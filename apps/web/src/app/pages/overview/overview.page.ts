import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MonitoringStore, type ActiveAlert } from '../../core/monitoring.store';
import {
  PARAMETER,
  STATUS_RANK,
  alertKind,
  bedOf,
  formatAgo,
  formatDuration,
  formatThreshold,
  formatValue,
  statusOf,
  type Status,
} from '../../core/view';
import { MonitorCard } from './monitor-card';

type Filter = 'all' | 'alarm' | 'stable' | 'stopped';
type Sort = 'severity' | 'bed';

const FILTERS: { id: Filter; label: string; matches: (s: Status) => boolean }[] = [
  { id: 'all', label: 'Tous', matches: () => true },
  { id: 'alarm', label: 'En alarme', matches: (s) => s === 'alarm' || s === 'technical' },
  { id: 'stable', label: 'Stables', matches: (s) => s === 'stable' },
  { id: 'stopped', label: 'Arrêtés', matches: (s) => s === 'stopped' },
];

/** Data older than this is shown as a warning in the "last data" indicator. */
const STALE_MS = 5000;

@Component({
  selector: 'app-overview-page',
  imports: [MonitorCard, RouterLink],
  templateUrl: './overview.page.html',
  styleUrl: './overview.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OverviewPage {
  protected readonly store = inject(MonitoringStore);

  protected readonly filter = signal<Filter>('all');
  protected readonly search = signal('');
  protected readonly sort = signal<Sort>('severity');

  private readonly withStatus = computed(() =>
    this.store.monitors().map((monitor) => ({ monitor, status: statusOf(monitor), bed: bedOf(monitor.deviceId) })),
  );

  protected readonly filters = computed(() =>
    FILTERS.map((f) => ({ ...f, count: this.withStatus().filter((m) => f.matches(m.status)).length })),
  );

  protected readonly cards = computed(() => {
    const filter = FILTERS.find((f) => f.id === this.filter())!;
    const query = this.search().trim().toLowerCase();
    const bySeverity = this.sort() === 'severity';
    return this.withStatus()
      .filter((m) => filter.matches(m.status))
      .filter(
        (m) =>
          !query ||
          `lit ${m.bed} ${m.monitor.patientId} ${m.monitor.deviceId}`.toLowerCase().includes(query),
      )
      .sort((a, b) => (bySeverity ? STATUS_RANK[a.status] - STATUS_RANK[b.status] : 0) || a.bed - b.bed)
      .map((m) => m.monitor);
  });

  protected readonly kpis = computed(() => {
    const monitors = this.store.monitors();
    const alerts = this.store.alerts();
    const critical = alerts.filter((a) => a.severity === 'critical');
    const technical = alerts.filter((a) => a.severity !== 'critical');
    const running = monitors.filter((m) => m.running).length;
    const stopped = monitors.length - running;
    const last = Math.max(0, ...monitors.map((m) => m.receivedAt ?? 0));
    const lost = monitors.reduce((sum, m) => sum + m.lostMessages, 0);
    return {
      running,
      total: monitors.length,
      stoppedText: stopped === 0 ? 'tous en marche' : `${stopped} arrêté${stopped > 1 ? 's' : ''}`,
      critical: critical.length,
      criticalText: critical.length ? [...new Set(critical.map(alertKind))].join(', ') : 'aucune',
      technical: technical.length,
      technicalText: technical.length ? 'capteur débranché' : 'aucune',
      lastText: last ? formatAgo(this.store.now() - last) : '—',
      lastStale: !last || this.store.now() - last > STALE_MS,
      lostText: lost === 0 ? 'aucune perte détectée' : `${lost} message${lost > 1 ? 's' : ''} perdu${lost > 1 ? 's' : ''}`,
    };
  });

  protected readonly alarmItems = computed(() => {
    const monitors = new Map(this.store.monitors().map((m) => [m.deviceId, m]));
    return this.store.alerts().map((a) => {
      const m = monitors.get(a.deviceId);
      return {
        alert: a,
        title: `Lit ${bedOf(a.deviceId)} · ${this.alarmTitle(a, m ? (a.parameter === 'spo2' ? m.spo2 : m.temperature) : null)}`,
        detail:
          a.type === 'technical'
            ? 'Alerte technique'
            : `Seuil ${a.operator === 'gt' ? '>' : '<'} ${formatThreshold(a.parameter, a.threshold)} · critique`,
        duration: formatDuration(this.store.now() - a.since),
      };
    });
  });

  protected setSort(value: string): void {
    this.sort.set(value === 'bed' ? 'bed' : 'severity');
  }

  private alarmTitle(a: ActiveAlert, current: number | null): string {
    const label = PARAMETER[a.parameter].label;
    if (a.type === 'technical') return `Capteur ${a.parameter === 'spo2' ? 'SpO2' : label.toLowerCase()}`;
    return current === null ? label : `${label} ${formatValue(a.parameter, current)} ${PARAMETER[a.parameter].unit}`;
  }
}
