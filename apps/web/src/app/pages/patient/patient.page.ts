import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import type { Command, Parameter } from '@starter/contracts';
import { EMPTY, Subject, catchError, concat, switchMap } from 'rxjs';
import type { AlertRecord, History } from '../../core/history';
import { MonitoringStore, type ActiveAlert, type MonitorState } from '../../core/monitoring.store';
import {
  PARAMETER,
  SCENARIO_LABEL,
  STATUS_LABEL,
  STATUS_RANK,
  bedOf,
  currentValue,
  formatAgo,
  formatClock,
  formatDuration,
  formatNumber,
  formatThreshold,
  formatTime,
  formatValue,
  ordinal,
  statusOf,
  INCIDENT,
} from '../../core/view';
import { AckDialog } from '../../shared/ack-dialog';
import { AlarmTimeline } from './alarm-timeline';
import { EventJournal } from './event-journal';
import { ThresholdsPanel, changedKeys, draftFrom, parseKey, type ThresholdDraft } from './thresholds-panel';
import { VitalChart, type AlarmBand, type ChartThresholds } from './vital-chart';

const PERIODS = [
  { minutes: 1, label: '1 min' },
  { minutes: 15, label: '15 min' },
  { minutes: 60, label: '1 h' },
];
/** While following live, statistics, alarms and the event log are reloaded this often. */
const REFRESH_MS = 5000;
const EPISODE_WINDOW_MS = 15 * 60_000;
const ACK_NAME_KEY = 'likitacare.acknowledgedBy';

const sameDraft = (a: ThresholdDraft, b: ThresholdDraft) => changedKeys(a, b).length === 0;

@Component({
  selector: 'app-patient-page',
  imports: [RouterLink, VitalChart, ThresholdsPanel, EventJournal, AlarmTimeline, AckDialog],
  templateUrl: './patient.page.html',
  styleUrl: './patient.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PatientPage {
  /** From the route /patients/:deviceId. */
  readonly deviceId = input<string>();

  protected readonly store = inject(MonitoringStore);
  private readonly router = inject(Router);

  protected readonly periods = PERIODS;
  protected readonly parameters: Parameter[] = ['spo2', 'temperature'];
  protected readonly minutes = signal(15);
  protected readonly follow = signal(true);
  protected readonly showMarkers = signal(true);
  protected readonly showNormal = signal(true);
  protected readonly hover = signal<number | null>(null);
  protected readonly history = signal<History | null>(null);
  protected readonly loadFailed = signal(false);
  protected readonly actionError = signal<string | null>(null);
  protected readonly applying = signal(false);
  /** End of the window while not following live. */
  private readonly frozenAt = signal<number | null>(null);
  private readonly reload$ = new Subject<void>();

  protected readonly monitor = computed(() => this.store.monitors().find((m) => m.deviceId === this.deviceId()) ?? null);
  protected readonly periodLabel = computed(() => PERIODS.find((p) => p.minutes === this.minutes())!.label);

  // ---- Thresholds: applied on the monitor, and the draft shown as a preview on the charts.
  protected readonly applied = computed(() => draftFrom(this.monitor()?.thresholds ?? []), { equal: sameDraft });
  protected readonly draft = linkedSignal(() => this.applied());

  // ---- Time window of the charts
  protected readonly to = computed(() => {
    const frozen = this.frozenAt();
    if (frozen !== null) return frozen;
    const lastLive = this.monitor()?.history.at(-1)?.t ?? 0;
    return Math.max(this.store.now(), lastLive);
  });
  protected readonly from = computed(() => this.to() - this.minutes() * 60_000);

  /** Stored readings, plus the live ones that arrived since they were loaded. */
  protected readonly points = computed(() => {
    const h = this.history();
    const stored = h?.points ?? [];
    if (!h || this.frozenAt() !== null) return stored;
    const after = (stored.at(-1)?.t ?? h.from) + h.bucketMs;
    return stored.concat((this.monitor()?.history ?? []).filter((p) => p.t >= after));
  });

  protected readonly header = computed(() => {
    const m = this.monitor();
    if (!m) return null;
    const status = statusOf(m);
    const patient = [
      'Patiente fictive',
      m.ageYears !== null && `${m.ageYears} ans`,
      m.gravida !== null && m.para !== null && `G${m.gravida}P${m.para}`,
      m.gestationalWeeks !== null && `${m.gestationalWeeks} SA`,
      m.admittedAt !== null && `admise à ${formatTime(m.admittedAt)}`,
    ].filter(Boolean);
    return {
      title: `Lit ${bedOf(m.deviceId)} · ${m.patientId}`,
      status,
      statusLabel: STATUS_LABEL[status],
      patient: patient.join(' · '),
      midwife: m.midwife,
      scenario: m.scenario ? SCENARIO_LABEL[m.scenario] : '—',
      lastData:
        m.receivedAt === null
          ? 'aucune'
          : `il y a ${formatAgo(this.store.now() - m.receivedAt)}${m.sequence !== null ? ` · n° ${formatNumber(m.sequence)}` : ''}`,
    };
  });

  /** One banner per active alarm, most severe first. */
  protected readonly banners = computed(() => {
    const m = this.monitor();
    if (!m) return [];
    const now = this.store.now();
    const records = this.history()?.alerts ?? [];
    return [...m.alerts]
      .sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'critical' ? -1 : 1))
      .map((active) => {
        const a = records.find((r) => r.id === active.id) ?? fromActive(active);
        const p = PARAMETER[a.parameter];
        const critical = a.severity === 'critical';
        const current = currentValue(m, a.parameter);
        const episodes = records.filter(
          (r) => r.parameter === a.parameter && r.type === a.type && r.operator === a.operator && r.start >= now - EPISODE_WINDOW_MS,
        ).length;
        const title = critical
          ? `Alarme critique · ${p.label}${current === null ? '' : ` ${formatValue(a.parameter, current)} ${p.unit}`} ${a.operator === 'gt' ? 'au-dessus du' : 'sous le'} seuil de ${formatThreshold(a.parameter, a.threshold)}`
          : `Alerte technique · Capteur ${p.label} débranché`;
        const detail = [
          `Depuis ${formatDuration(now - a.start)}`,
          a.raisedAt !== null ? `déclenchée à ${formatClock(a.raisedAt)}` : `détectée à ${formatClock(a.start)}`,
          episodes > 1 && `${ordinal(episodes)} épisode en 15 min`,
          a.acknowledgedAt !== null ? `acquittée par ${a.acknowledgedBy}` : 'non acquittée',
        ].filter(Boolean);
        return { alert: a, critical, title, detail: detail.join(' · ') };
      });
  });

  protected readonly charts = computed(() => {
    const m = this.monitor();
    const [draft, applied] = [this.draft(), this.applied()];
    const spo2High = m?.thresholds.find((t) => t.parameter === 'spo2' && t.operator === 'gt')?.value ?? null;
    const thresholds = (d: ThresholdDraft): Record<Parameter, ChartThresholds> => ({
      spo2: { lt: d['spo2:lt'], gt: spo2High },
      temperature: { lt: d['temperature:lt'], gt: d['temperature:gt'] },
    });
    const [preview, current] = [thresholds(draft), thresholds(applied)];
    return this.parameters.map((parameter) => ({
      parameter,
      thresholds: preview[parameter],
      applied: current[parameter],
      alarms: this.alarmBands(parameter),
      current: m?.running ? currentValue(m, parameter) : null,
      stats: this.history()?.stats[parameter] ?? null,
      alarmed: !!m?.alerts.some((a) => a.parameter === parameter && a.severity === 'critical'),
    }));
  });

  private readonly ackDialog = viewChild.required(AckDialog);

  constructor() {
    this.reload$
      .pipe(
        switchMap(() =>
          this.store.history(this.deviceId()!, this.minutes()).pipe(
            catchError(() => {
              this.loadFailed.set(true);
              return EMPTY;
            }),
          ),
        ),
        takeUntilDestroyed(),
      )
      .subscribe((h) => {
        this.history.set(h);
        this.loadFailed.set(false);
      });

    // Reload when the monitor, the period or the set of active alarms changes.
    const alertIds = computed(() => this.monitor()?.alerts.map((a) => a.id).join() ?? '');
    effect(() => {
      const [id] = [this.deviceId(), this.minutes(), alertIds()];
      if (id) untracked(() => this.reload$.next());
    });
    effect(() => {
      this.deviceId();
      untracked(() => this.history.set(null));
    });

    const timer = setInterval(() => {
      if (this.deviceId() && this.frozenAt() === null) this.reload$.next();
    }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));

    // /patients without a monitor: open the most severe one.
    effect(() => {
      if (this.deviceId() || !this.store.loaded()) return;
      const first = mostSevere(this.store.monitors());
      if (first) void this.router.navigate(['/patients', first.deviceId], { replaceUrl: true });
    });
  }

  protected setFollow(on: boolean): void {
    this.follow.set(on);
    this.frozenAt.set(on ? null : this.to());
    if (on) this.reload$.next();
  }

  protected setPeriod(minutes: number): void {
    this.minutes.set(minutes);
    if (this.frozenAt() !== null) this.frozenAt.set(this.store.now());
  }

  protected toggleSending(): void {
    const m = this.monitor();
    if (!m) return;
    if (m.running && !confirm(`Arrêter l'envoi des données de ${m.deviceId} ? La surveillance de ce lit sera interrompue.`)) {
      return;
    }
    this.actionError.set(null);
    this.store.sendCommand(m.deviceId, { command: m.running ? 'stop' : 'start' }).subscribe({
      next: () => this.reload$.next(),
      error: () => this.actionError.set(INCIDENT),
    });
  }

  protected applyThresholds(): void {
    const id = this.deviceId();
    if (!id) return;
    const draft = this.draft();
    const commands: Command[] = changedKeys(draft, this.applied()).map((key) => {
      const [parameter, operator] = parseKey(key);
      const value = draft[key];
      return value === null
        ? { command: 'remove-threshold', parameter, operator }
        : { command: 'set-threshold', parameter, operator, value };
    });
    this.applying.set(true);
    this.actionError.set(null);
    concat(...commands.map((c) => this.store.sendCommand(id, c))).subscribe({
      complete: () => {
        this.applying.set(false);
        this.reload$.next();
      },
      error: () => {
        this.applying.set(false);
        this.actionError.set(INCIDENT);
      },
    });
  }

  protected openAck(alert: AlertRecord): void {
    const m = this.monitor();
    this.ackDialog().open({ ...alert, deviceId: m?.deviceId, who: m ? `Lit ${bedOf(m.deviceId)}` : undefined }, m?.midwife ?? null);
  }

  protected onAcknowledged(): void {
    this.reload$.next();
  }

  /** Threshold alarms of one parameter in the window, numbered in order. */
  private alarmBands(parameter: Parameter): AlarmBand[] {
    const [from, to] = [this.from(), this.to()];
    return (this.history()?.alerts ?? [])
      .filter((a) => a.type === 'threshold' && a.parameter === parameter && (a.clearedAt ?? to) >= from && a.start <= to)
      .map((a, i) => ({ start: a.start, end: a.clearedAt ?? to, number: i + 1, acknowledged: a.acknowledgedAt !== null }));
  }
}

function fromActive(a: ActiveAlert): AlertRecord {
  return {
    ...a,
    value: null,
    raisedAt: null,
    clearedAt: null,
    start: a.since,
    acknowledgedAt: null,
    acknowledgedBy: null,
    acknowledgeReason: null,
    missing: null,
  };
}

function mostSevere(monitors: MonitorState[]): MonitorState | undefined {
  return [...monitors].sort(
    (a, b) => STATUS_RANK[statusOf(a)] - STATUS_RANK[statusOf(b)] || bedOf(a.deviceId) - bedOf(b.deviceId),
  )[0];
}
