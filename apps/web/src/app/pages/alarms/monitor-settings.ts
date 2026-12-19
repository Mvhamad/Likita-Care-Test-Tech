import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import type { Command, Operator, Parameter } from '@starter/contracts';
import { NgTemplateOutlet } from '@angular/common';
import { concat } from 'rxjs';
import { MonitoringStore, type MonitorState } from '../../core/monitoring.store';
import { INCIDENT, THRESHOLD_LIMITS, bedOf, formatNumber, formatThreshold, parseThreshold } from '../../core/view';

/** The three thresholds edited here, in column order. */
const COLUMNS: { key: Key; parameter: Parameter; operator: Operator; label: string }[] = [
  { key: 'spo2Lt', parameter: 'spo2', operator: 'lt', label: 'SpO2 <' },
  { key: 'tempLt', parameter: 'temperature', operator: 'lt', label: 'Température <' },
  { key: 'tempGt', parameter: 'temperature', operator: 'gt', label: 'Température >' },
];
type Key = 'spo2Lt' | 'tempLt' | 'tempGt';

/** What the row editor holds: thresholds as typed, and the switches. */
interface Draft extends Record<Key, string> {
  spo2On: boolean;
  temperatureOn: boolean;
  running: boolean;
}

/** Target being edited: a monitor id, or 'all' for "Appliquer à tous". */
type Target = string;

function thresholdOf(m: MonitorState, c: (typeof COLUMNS)[number]): number | null {
  return m.thresholds.find((t) => t.parameter === c.parameter && t.operator === c.operator)?.value ?? null;
}

function draftOf(m: MonitorState): Draft {
  const text = (c: (typeof COLUMNS)[number]) => {
    const v = thresholdOf(m, c);
    return v === null ? '' : formatNumber(v, c.parameter === 'spo2' ? 0 : 1);
  };
  return {
    spo2Lt: text(COLUMNS[0]),
    tempLt: text(COLUMNS[1]),
    tempGt: text(COLUMNS[2]),
    spo2On: m.spo2Enabled,
    temperatureOn: m.temperatureEnabled,
    running: m.running,
  };
}

/** Thresholds and sending of every monitor; each change is sent as a command to the monitor. */
@Component({
  selector: 'app-monitor-settings',
  imports: [NgTemplateOutlet],
  templateUrl: './monitor-settings.html',
  styleUrl: './monitor-settings.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MonitorSettings {
  private readonly store = inject(MonitoringStore);

  protected readonly columns = COLUMNS;
  protected readonly editing = signal<Target | null>(null);
  protected readonly draft = signal<Draft | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly rows = computed(() =>
    [...this.store.monitors()]
      .sort((a, b) => bedOf(a.deviceId) - bedOf(b.deviceId))
      .map((m) => ({
        monitor: m,
        label: `Lit ${bedOf(m.deviceId)} · ${m.deviceId}`,
        thresholds: COLUMNS.map((c) => {
          const v = thresholdOf(m, c);
          return v === null ? '—' : formatThreshold(c.parameter, v);
        }),
        sending: m.pendingCommand
          ? { tone: 'pending', label: 'En attente…' }
          : m.running
            ? { tone: 'on', label: 'Actif' }
            : { tone: 'off', label: 'Arrêté' },
      })),
  );

  protected edit(target: Target): void {
    const source = target === 'all' ? this.rows()[0]?.monitor : this.store.monitors().find((m) => m.deviceId === target);
    if (!source) return;
    this.editing.set(target);
    this.draft.set(draftOf(source));
    this.error.set(null);
  }

  protected cancel(): void {
    this.editing.set(null);
    this.draft.set(null);
    this.error.set(null);
  }

  protected update<K extends keyof Draft>(key: K, value: Draft[K]): void {
    this.draft.update((d) => (d ? { ...d, [key]: value } : d));
  }

  protected start(m: MonitorState): void {
    this.send(m.deviceId, [{ command: 'start' }]);
  }

  protected save(): void {
    const target = this.editing();
    const draft = this.draft();
    if (!target || !draft) return;

    const values = COLUMNS.map((c) => parseThreshold(c.parameter, draft[c.key]));
    if (values.some((v) => v === undefined)) {
      const { spo2, temperature } = THRESHOLD_LIMITS;
      this.error.set(
        `Valeur invalide : SpO2 entre ${spo2.min} et ${spo2.max} %, température entre ${formatNumber(temperature.min)} et ${formatNumber(temperature.max)} °C.`,
      );
      return;
    }
    const [, tempLow, tempHigh] = values as (number | null)[];
    if (tempLow != null && tempHigh != null && tempLow >= tempHigh) {
      this.error.set('Le seuil bas de température doit être inférieur au seuil haut.');
      return;
    }

    const monitor = target === 'all' ? null : this.store.monitors().find((m) => m.deviceId === target)!;
    const commands: Command[] = [];
    COLUMNS.forEach((c, i) => {
      const value = values[i] as number | null;
      // For "all", every threshold is sent so all monitors end up identical.
      if (monitor && value === thresholdOf(monitor, c)) return;
      commands.push(
        value === null
          ? { command: 'remove-threshold', parameter: c.parameter, operator: c.operator }
          : { command: 'set-threshold', parameter: c.parameter, operator: c.operator, value },
      );
    });
    if (!monitor || draft.spo2On !== monitor.spo2Enabled || draft.temperatureOn !== monitor.temperatureEnabled) {
      commands.push({ command: 'set-parameters', spo2: draft.spo2On, temperature: draft.temperatureOn });
    }
    if (monitor && draft.running !== monitor.running) {
      if (!draft.running && !confirm(`Arrêter l'envoi des données de ${monitor.deviceId} ? La surveillance de ce lit sera interrompue.`)) {
        return;
      }
      commands.push({ command: draft.running ? 'start' : 'stop' });
    }
    if (!monitor && !confirm(`Appliquer ces réglages aux ${this.rows().length} moniteurs ?`)) return;
    if (commands.length === 0) {
      this.cancel();
      return;
    }
    this.send(target, commands, () => this.cancel());
  }

  private send(target: Target, commands: Command[], done?: () => void): void {
    this.busy.set(true);
    this.error.set(null);
    concat(...commands.map((c) => this.store.sendCommand(target, c))).subscribe({
      complete: () => {
        this.busy.set(false);
        done?.();
      },
      error: () => {
        this.busy.set(false);
        this.error.set(INCIDENT);
      },
    });
  }
}
