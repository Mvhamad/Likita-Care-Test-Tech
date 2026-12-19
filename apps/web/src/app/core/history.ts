// Shape of GET /api/monitors/:deviceId/history, converted to epoch milliseconds.
import type { Command, Operator, Parameter } from '@starter/contracts';
import type { HistoryPoint } from './monitoring.store';

export interface Stats {
  min: number | null;
  max: number | null;
  avg: number | null;
  outsideMs: number;
}

export interface AlertRecord {
  id: string;
  type: 'threshold' | 'technical';
  severity: 'critical' | 'warning';
  parameter: Parameter;
  operator: Operator | null;
  threshold: number | null;
  /** Value that raised the alarm. */
  value: number | null;
  /** Null when the alarm started while the API was down. */
  raisedAt: number | null;
  clearedAt: number | null;
  /** raisedAt, or when the API first saw the alarm. */
  start: number;
  acknowledgedAt: number | null;
  acknowledgedBy: string | null;
  acknowledgeReason: string | null;
  /** Probe disconnected: sequences that arrived without a value. */
  missing: { from: number; to: number } | null;
}

export interface CommandRecord {
  id: string;
  target: string;
  payload: Command;
  sentAt: number;
  confirmedAt: number | null;
}

export interface History {
  from: number;
  to: number;
  /** Readings are averaged per bucket of this size. */
  bucketMs: number;
  points: HistoryPoint[];
  stats: Record<Parameter, Stats>;
  alerts: AlertRecord[];
  commands: CommandRecord[];
}

type Dated<T, K extends keyof T> = Omit<T, K> & { [P in K]: string | null };

export interface HistoryDto {
  from: string;
  to: string;
  bucketMs: number;
  points: HistoryPoint[];
  stats: Record<Parameter, Stats>;
  alerts: (Dated<Omit<AlertRecord, 'start'>, 'raisedAt' | 'clearedAt' | 'acknowledgedAt'> & { receivedAt: string })[];
  commands: Dated<CommandRecord, 'sentAt' | 'confirmedAt'>[];
}

const ms = (iso: string | null) => (iso ? Date.parse(iso) : null);

type AlertDto = HistoryDto['alerts'][number];

function toAlert(a: AlertDto): AlertRecord {
  return {
    id: a.id,
    type: a.type,
    severity: a.severity,
    parameter: a.parameter,
    operator: a.operator,
    threshold: a.threshold,
    value: a.value,
    raisedAt: ms(a.raisedAt),
    clearedAt: ms(a.clearedAt),
    start: ms(a.raisedAt) ?? Date.parse(a.receivedAt),
    acknowledgedAt: ms(a.acknowledgedAt),
    acknowledgedBy: a.acknowledgedBy,
    acknowledgeReason: a.acknowledgeReason,
    missing: a.missing ?? null,
  };
}

// ---- GET /api/alerts: alarm history list

export type AlarmFilter = 'all' | 'active' | 'critical' | 'technical';

export interface AlarmRow extends AlertRecord {
  deviceId: string;
  patientId: string;
}

export interface AlarmPage {
  counts: Record<AlarmFilter, number>;
  total: number;
  page: number;
  pageSize: number;
  items: AlarmRow[];
}

export interface AlarmPageDto extends Omit<AlarmPage, 'items'> {
  items: (AlertDto & { deviceId: string; patientId: string })[];
}

export function toAlarmPage(p: AlarmPageDto): AlarmPage {
  return { ...p, items: p.items.map((a) => ({ ...toAlert(a), deviceId: a.deviceId, patientId: a.patientId })) };
}

export function toHistory(h: HistoryDto): History {
  return {
    from: Date.parse(h.from),
    to: Date.parse(h.to),
    bucketMs: h.bucketMs,
    points: h.points,
    stats: h.stats,
    alerts: h.alerts.map(toAlert),
    commands: h.commands.map((c) => ({ ...c, sentAt: Date.parse(c.sentAt!), confirmedAt: ms(c.confirmedAt) })),
  };
}
