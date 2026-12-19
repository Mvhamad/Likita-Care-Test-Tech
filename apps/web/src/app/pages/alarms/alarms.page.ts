import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';
import { EMPTY, Subject, catchError, switchMap } from 'rxjs';
import type { AlarmFilter, AlarmPage, AlarmRow } from '../../core/history';
import { MonitoringStore, type AlarmQuery } from '../../core/monitoring.store';
import { PARAMETER, bedOf, currentValue, formatClock, formatDuration, formatThreshold, formatTime, formatValue } from '../../core/view';
import { AckDialog } from '../../shared/ack-dialog';
import { MonitorSettings } from './monitor-settings';

const FILTERS: { id: AlarmFilter; label: string }[] = [
  { id: 'all', label: 'Toutes' },
  { id: 'active', label: 'Actives' },
  { id: 'critical', label: 'Critiques' },
  { id: 'technical', label: 'Techniques' },
];

type Period = 'today' | 'hour' | 'day' | 'week';
const PERIODS: { id: Period; label: string }[] = [
  { id: 'today', label: "aujourd'hui" },
  { id: 'hour', label: 'dernière heure' },
  { id: 'day', label: '24 dernières heures' },
  { id: 'week', label: '7 derniers jours' },
];

const PAGE_SIZE = 20;
/** Acknowledgements made on another screen show up within this delay. */
const REFRESH_MS = 10_000;

function periodStart(period: Period, now = Date.now()): number {
  if (period === 'hour') return now - 3_600_000;
  if (period === 'day') return now - 86_400_000;
  if (period === 'week') return now - 7 * 86_400_000;
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  return today.getTime();
}

@Component({
  selector: 'app-alarms-page',
  imports: [RouterLink, AckDialog, MonitorSettings],
  templateUrl: './alarms.page.html',
  styleUrl: './alarms.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AlarmsPage {
  protected readonly store = inject(MonitoringStore);
  private readonly ackDialog = viewChild.required(AckDialog);

  protected readonly periods = PERIODS;
  protected readonly filter = signal<AlarmFilter>('active');
  protected readonly deviceId = signal<string | null>(null);
  protected readonly period = signal<Period>('today');
  protected readonly page = signal(1);
  protected readonly result = signal<AlarmPage | null>(null);
  protected readonly loadFailed = signal(false);
  private readonly reload$ = new Subject<void>();

  /** Recomputed when a filter changes, so "today" or "last hour" start from that moment. */
  private readonly query = computed<AlarmQuery>(() => ({
    from: periodStart(this.period()),
    deviceId: this.deviceId(),
    filter: this.filter(),
    page: this.page(),
    pageSize: PAGE_SIZE,
  }));

  protected readonly csvUrl = computed(() => this.store.alarmsCsvUrl({ ...this.query(), page: 1 }));

  protected readonly monitorOptions = computed(() =>
    [...this.store.monitors()]
      .sort((a, b) => bedOf(a.deviceId) - bedOf(b.deviceId))
      .map((m) => ({ id: m.deviceId, label: `Lit ${bedOf(m.deviceId)} · ${m.deviceId}` })),
  );

  protected readonly filters = computed(() => {
    const counts = this.result()?.counts;
    return FILTERS.map((f) => ({ ...f, count: counts?.[f.id] ?? 0 }));
  });

  protected readonly pages = computed(() => {
    const r = this.result();
    return r ? Math.max(1, Math.ceil(r.total / r.pageSize)) : 1;
  });

  protected readonly rows = computed(() => {
    const monitors = new Map(this.store.monitors().map((m) => [m.deviceId, m]));
    const now = this.store.now();
    return (this.result()?.items ?? []).map((a) => {
      const active = a.clearedAt === null;
      const technical = a.type === 'technical';
      const monitor = monitors.get(a.deviceId);
      // An active alarm shows the current value, an ended one the value that raised it.
      const value = technical ? null : active && monitor?.running ? currentValue(monitor, a.parameter) : a.value;
      return {
        alert: a,
        active,
        technical,
        state: active ? (technical ? 'Active · technique' : 'Active · critique') : 'Terminée',
        tone: active ? (technical ? 'technical' : 'critical') : 'ended',
        start: formatClock(a.start),
        startTitle: new Date(a.start).toLocaleString('fr-FR'),
        who: `Lit ${bedOf(a.deviceId)} · ${a.patientId}`,
        parameter: technical ? `Capteur ${PARAMETER[a.parameter].label}` : PARAMETER[a.parameter].label,
        value: value === null ? '—' : `${formatValue(a.parameter, value)}\u00a0${PARAMETER[a.parameter].unit}`,
        threshold: technical ? 'débranché' : `${a.operator === 'gt' ? '>' : '<'} ${formatThreshold(a.parameter, a.threshold)}`,
        duration: formatDuration((a.clearedAt ?? now) - a.start),
        acknowledged:
          a.acknowledgedAt !== null
            ? `${a.acknowledgedBy} · ${formatTime(a.acknowledgedAt)}`
            : active ? '—' : 'Non acquittée',
        canAcknowledge: active && a.acknowledgedAt === null,
      };
    });
  });

  constructor() {
    this.reload$
      .pipe(
        switchMap(() =>
          this.store.alarms(untracked(() => this.query())).pipe(
            catchError(() => {
              this.loadFailed.set(true);
              return EMPTY;
            }),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((r) => {
        this.result.set(r);
        this.loadFailed.set(false);
      });

    // Reload when a filter changes or an alarm starts or ends anywhere.
    const activeIds = computed(() => this.store.alerts().map((a) => a.id).join());
    effect(() => {
      this.query();
      activeIds();
      untracked(() => this.reload$.next());
    });
    const timer = setInterval(() => this.reload$.next(), REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected setFilter(filter: AlarmFilter): void {
    this.filter.set(filter);
    this.page.set(1);
  }

  protected setDevice(value: string): void {
    this.deviceId.set(value || null);
    this.page.set(1);
  }

  protected setPeriod(value: string): void {
    this.period.set(PERIODS.find((p) => p.id === value)?.id ?? 'today');
    this.page.set(1);
  }

  protected acknowledge(row: { alert: AlarmRow; who: string }): void {
    const midwife = this.store.monitors().find((m) => m.deviceId === row.alert.deviceId)?.midwife ?? null;
    this.ackDialog().open({ ...row.alert, who: row.who }, midwife);
  }

  protected reload(): void {
    this.reload$.next();
  }
}
