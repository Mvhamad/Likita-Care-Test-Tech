import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { map } from 'rxjs';
import type { Command, Operator, Parameter, ScenarioName, Threshold, VitalsMessage } from '@starter/contracts';
import { toAlarmPage, toHistory, type AlarmFilter, type AlarmPageDto, type HistoryDto } from './history';

export interface AlarmQuery {
  /** Epoch ms: alarms that started from then, plus every active one. */
  from: number;
  deviceId: string | null;
  filter: AlarmFilter;
  page: number;
  pageSize: number;
}

function alarmParams(q: AlarmQuery): Record<string, string | number> {
  const params: Record<string, string | number> = {
    from: new Date(q.from).toISOString(),
    filter: q.filter,
    page: q.page,
    pageSize: q.pageSize,
  };
  if (q.deviceId) params['deviceId'] = q.deviceId;
  return params;
}

const HISTORY_MS = 60_000;

export interface HistoryPoint {
  t: number;
  spo2: number | null;
  temperature: number | null;
}

export interface ActiveAlert {
  id: string;
  deviceId: string;
  type: 'threshold' | 'technical';
  severity: 'critical' | 'warning';
  parameter: Parameter;
  operator: Operator | null;
  threshold: number | null;
  /** When it started (or when we first saw it, if it started while the API was down). */
  since: number;
  acknowledged: boolean;
}

/** One monitor as the screens use it. Times are epoch milliseconds. */
export interface MonitorState {
  deviceId: string;
  patientId: string;
  ageYears: number | null;
  gestationalWeeks: number | null;
  gravida: number | null;
  para: number | null;
  admittedAt: number | null;
  midwife: string | null;
  scenario: ScenarioName | null;
  running: boolean;
  stoppedAt: number | null;
  thresholds: Threshold[];
  receivedAt: number | null;
  spo2At: number | null;
  temperatureAt: number | null;
  lostMessages: number;
  /** A command sent to this monitor is not confirmed yet. */
  pendingCommand: boolean;
  spo2Enabled: boolean;
  temperatureEnabled: boolean;
  sequence: number | null;
  spo2: number | null;
  temperature: number | null;
  history: HistoryPoint[];
  alerts: ActiveAlert[];
}

// Shape of GET /api/overview.
interface OverviewDto {
  clearedToday: number;
  monitors: {
    deviceId: string;
    patientId: string;
    patient: {
      ageYears: number | null;
      gestationalWeeks: number | null;
      gravida: number | null;
      para: number | null;
      admittedAt: string | null;
      midwife: string | null;
    };
    scenario: ScenarioName | null;
    running: boolean;
    stoppedAt: string | null;
    thresholds: Threshold[];
    receivedAt: string | null;
    spo2At: string | null;
    temperatureAt: string | null;
    lostMessages: number;
    pendingCommand: boolean;
    enabled: { spo2: boolean; temperature: boolean };
    lastVitals: { sequence: number; spo2: number | null; temperature: number | null } | null;
    history: HistoryPoint[];
    activeAlerts: (Omit<ActiveAlert, 'since' | 'acknowledged'> & {
      raisedAt: string | null;
      receivedAt: string;
      acknowledgedAt: string | null;
    })[];
  }[];
}

const ms = (iso: string | null) => (iso ? Date.parse(iso) : null);

/**
 * Live state of every monitor: loaded from GET /api/overview, then updated by the
 * server-sent events of GET /api/stream (each vitals message, and 'changed' to reload).
 */
@Injectable({ providedIn: 'root' })
export class MonitoringStore {
  private readonly http = inject(HttpClient);

  readonly monitors = signal<MonitorState[]>([]);
  readonly clearedToday = signal(0);
  readonly loaded = signal(false);
  readonly loadFailed = signal(false);
  /** True while the live stream is open. */
  readonly connected = signal(false);
  /** Current time, refreshed every second for durations and clocks. */
  readonly now = signal(Date.now());

  readonly alerts = computed(() =>
    this.monitors()
      .flatMap((m) => m.alerts)
      .sort((a, b) => severityRank(a) - severityRank(b) || a.since - b.since),
  );
  readonly criticalCount = computed(() => this.alerts().filter((a) => a.severity === 'critical').length);

  private reloading = false;
  private reloadAgain = false;

  constructor() {
    this.reload();
    setInterval(() => this.now.set(Date.now()), 1000);
    if (typeof EventSource === 'undefined') return; // tests
    const stream = new EventSource('/api/stream');
    stream.onopen = () => {
      this.connected.set(true);
      this.reload(); // catch up on what happened while disconnected
    };
    stream.onerror = () => this.connected.set(false); // EventSource reconnects by itself
    stream.addEventListener('vitals', (e) => this.applyVitals(JSON.parse(e.data)));
    stream.addEventListener('changed', () => this.reload());
  }

  sendCommand(deviceId: string, command: Command) {
    return this.http.post<void>(`/api/monitors/${encodeURIComponent(deviceId)}/commands`, command);
  }

  /** Readings of the last `minutes`, with the alarms and commands of the last hour. */
  history(deviceId: string, minutes: number) {
    return this.http
      .get<HistoryDto>(`/api/monitors/${encodeURIComponent(deviceId)}/history`, { params: { minutes } })
      .pipe(map(toHistory));
  }

  /** Alarm history list: one page and the count of each filter. */
  alarms(query: AlarmQuery) {
    return this.http.get<AlarmPageDto>('/api/alerts', { params: alarmParams(query) }).pipe(map(toAlarmPage));
  }

  /** Download link of the same alarms as CSV. */
  alarmsCsvUrl(query: AlarmQuery): string {
    return `/api/alerts/export?${new URLSearchParams(alarmParams(query) as Record<string, string>)}`;
  }

  acknowledge(alertId: string, by: string, reason: string) {
    return this.http.post<void>(`/api/alerts/${encodeURIComponent(alertId)}/acknowledge`, { by, reason });
  }

  /** Reloads the overview; calls made during a reload are merged into one more reload. */
  reload(): void {
    if (this.reloading) {
      this.reloadAgain = true;
      return;
    }
    this.reloading = true;
    this.http.get<OverviewDto>('/api/overview').subscribe({
      next: (o) => {
        this.monitors.set(o.monitors.map(toState));
        this.clearedToday.set(o.clearedToday);
        this.loaded.set(true);
        this.loadFailed.set(false);
      },
      error: () => this.loadFailed.set(true),
    }).add(() => {
      this.reloading = false;
      if (this.reloadAgain) {
        this.reloadAgain = false;
        this.reload();
      }
    });
  }

  private applyVitals(v: VitalsMessage): void {
    const now = Date.now();
    let known = false;
    this.monitors.update((list) =>
      list.map((m) => {
        if (m.deviceId !== v.deviceId) return m;
        known = true;
        if (m.sequence === v.sequence) return m;
        const t = Date.parse(v.timestamp);
        const point = { t, spo2: v.spo2?.value ?? null, temperature: v.temperature?.value ?? null };
        return {
          ...m,
          scenario: v.scenario,
          running: true,
          stoppedAt: null,
          sequence: v.sequence,
          spo2: point.spo2,
          temperature: point.temperature,
          receivedAt: now,
          spo2At: point.spo2 === null ? m.spo2At : now,
          temperatureAt: point.temperature === null ? m.temperatureAt : now,
          history: [...m.history.filter((p) => p.t >= t - HISTORY_MS), point],
        };
      }),
    );
    if (!known) this.reload(); // a monitor we have not loaded yet
  }

}

export function severityRank(a: Pick<ActiveAlert, 'severity'>): number {
  return a.severity === 'critical' ? 0 : 1;
}

function toState(m: OverviewDto['monitors'][number]): MonitorState {
  return {
    deviceId: m.deviceId,
    patientId: m.patientId,
    ageYears: m.patient.ageYears,
    gestationalWeeks: m.patient.gestationalWeeks,
    gravida: m.patient.gravida,
    para: m.patient.para,
    admittedAt: ms(m.patient.admittedAt),
    midwife: m.patient.midwife,
    scenario: m.scenario,
    running: m.running,
    stoppedAt: ms(m.stoppedAt),
    thresholds: m.thresholds,
    receivedAt: ms(m.receivedAt),
    spo2At: ms(m.spo2At),
    temperatureAt: ms(m.temperatureAt),
    lostMessages: m.lostMessages,
    pendingCommand: m.pendingCommand,
    spo2Enabled: m.enabled.spo2,
    temperatureEnabled: m.enabled.temperature,
    sequence: m.lastVitals?.sequence ?? null,
    spo2: m.lastVitals?.spo2 ?? null,
    temperature: m.lastVitals?.temperature ?? null,
    history: m.history,
    alerts: m.activeAlerts.map((a) => ({
      id: a.id,
      deviceId: a.deviceId,
      type: a.type,
      severity: a.severity,
      parameter: a.parameter,
      operator: a.operator,
      threshold: a.threshold,
      since: ms(a.raisedAt) ?? Date.parse(a.receivedAt),
      acknowledged: a.acknowledgedAt !== null,
    })),
  };
}
