// Display rules shared by the screens: status, labels and French formatting.
import type { Command, Parameter, ScenarioName } from '@starter/contracts';
import type { ActiveAlert, MonitorState } from './monitoring.store';

export type Status = 'alarm' | 'technical' | 'stopped' | 'stable';

export const STATUS_LABEL: Record<Status, string> = {
  alarm: 'Alarme',
  technical: 'Capteur débranché',
  stopped: 'Envoi arrêté',
  stable: 'Stable',
};

/** Lower is more severe: used to show patients in alarm first. */
export const STATUS_RANK: Record<Status, number> = { alarm: 0, technical: 1, stable: 2, stopped: 3 };

export const PARAMETER: Record<Parameter, { label: string; unit: string; decimals: number }> = {
  spo2: { label: 'SpO2', unit: '%', decimals: 0 },
  temperature: { label: 'Température', unit: '°C', decimals: 1 },
};

export function statusOf(m: MonitorState): Status {
  if (m.alerts.some((a) => a.severity === 'critical')) return 'alarm';
  if (m.alerts.length > 0) return 'technical';
  if (!m.running) return 'stopped';
  return 'stable';
}

// ponytail: bed number = monitor number (MON-002 -> Lit 2). Add a bed column if beds and monitors can differ.
export function bedOf(deviceId: string): number {
  return Number(/\d+$/.exec(deviceId)?.[0] ?? 0);
}

export function formatNumber(value: number, decimals = 0): string {
  return value.toLocaleString('fr-FR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

export function formatValue(parameter: Parameter, value: number): string {
  return formatNumber(value, PARAMETER[parameter].decimals);
}

/** Thresholds without trailing zero: "35 °C", "38,5 °C", "90 %". */
export function formatThreshold(parameter: Parameter, value: number | null): string {
  const text = (value ?? 0).toLocaleString('fr-FR', { maximumFractionDigits: PARAMETER[parameter].decimals });
  return `${text}\u00a0${PARAMETER[parameter].unit}`;
}

/** 00:42, or 1:02:05 past an hour. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const [h, m, s] = [Math.floor(total / 3600), Math.floor(total / 60) % 60, total % 60];
  const mmss = `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

/** "1 s", "6 min", "2 h" (never "0 s": data just received reads "1 s"). */
export function formatAgo(ms: number): string {
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h`;
}

export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

/** "SpO2 86 % < 90 %" or "Capteur SpO2 débranché". */
export function alertTitle(a: ActiveAlert, current: number | null): string {
  const p = PARAMETER[a.parameter];
  const label = a.parameter === 'spo2' ? 'SpO2' : 'Température';
  if (a.type === 'technical') return `Capteur ${label} débranché`;
  const value = current === null ? '' : ` ${formatValue(a.parameter, current)}\u00a0${p.unit}`;
  return `${label}${value} ${a.operator === 'gt' ? '>' : '<'} ${formatThreshold(a.parameter, a.threshold)}`;
}

/** "SpO2 basse", "Température haute"... */
export function alertKind(a: ActiveAlert): string {
  const label = a.parameter === 'spo2' ? 'SpO2' : 'Température';
  return `${label} ${a.operator === 'gt' ? 'haute' : 'basse'}`;
}

export function currentValue(m: MonitorState, parameter: Parameter): number | null {
  return parameter === 'spo2' ? m.spo2 : m.temperature;
}

export const SCENARIO_LABEL: Record<ScenarioName, string> = {
  normal: 'Normal',
  desaturation: 'Désaturation',
  fever: 'Fièvre',
  hypothermia: 'Hypothermie',
  'sensor-disconnected': 'Capteur débranché',
};

/** "14:31:25" */
export function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString('fr-FR');
}

/** "1 min 52 s", "0 s", "1 h 05 min". */
export function formatSpan(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor(s / 60) % 60).padStart(2, '0')} min`;
}

/** "1er", "2e"... */
export function ordinal(n: number): string {
  return n === 1 ? '1er' : `${n}e`;
}

const OPERATOR_SIGN = { lt: '<', gt: '>' } as const;

/** French description of a command, for the event log: "seuil SpO2 < 90 %". */
export function describeCommand(c: Command): string {
  switch (c.command) {
    case 'start':
      return "reprise de l'envoi";
    case 'stop':
      return "arrêt de l'envoi";
    case 'set-scenario':
      return `scénario ${SCENARIO_LABEL[c.scenario]}`;
    case 'set-threshold':
      return `seuil ${PARAMETER[c.parameter].label} ${OPERATOR_SIGN[c.operator]} ${formatThreshold(c.parameter, c.value)}`;
    case 'remove-threshold':
      return `suppression du seuil ${PARAMETER[c.parameter].label} ${OPERATOR_SIGN[c.operator]}`;
    case 'set-parameters': {
      const state = (on: boolean | undefined) => (on === undefined ? 'inchangée' : on ? 'activée' : 'désactivée');
      return `paramètres : SpO2 ${state(c.spo2)}, température ${state(c.temperature)}`;
    }
  }
}

/** Threshold values accepted when typed (sliders may show a narrower range). */
export const THRESHOLD_LIMITS: Record<Parameter, { min: number; max: number; step: number }> = {
  spo2: { min: 50, max: 100, step: 1 },
  temperature: { min: 30, max: 45, step: 0.1 },
};

/**
 * Reads a typed threshold ("35,5", "35.5", "90 %"): a number, null when empty (no threshold),
 * or undefined when invalid or out of THRESHOLD_LIMITS.
 */
export function parseThreshold(parameter: Parameter, raw: string): number | null | undefined {
  const text = raw.replace(/[%°C\s]/g, '').replace(',', '.');
  if (text === '') return null;
  const n = Number(text);
  const { min, max, step } = THRESHOLD_LIMITS[parameter];
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return Number((Math.round(n / step) * step).toFixed(1));
}

/** The only message shown for unexpected errors (details are in the API logs, by correlationId). */
export const INCIDENT = 'Un incident est survenu, réessayez plus tard ou contactez le support.';
