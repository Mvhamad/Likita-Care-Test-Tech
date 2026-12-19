import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, In, MoreThanOrEqual } from 'typeorm';
import type { Operator, Parameter } from '@starter/contracts';
import { Alert, CommandLog, Monitor } from './entities.js';
import type { AlertFilter, AlertsQuery } from './requests.dto.js';

/** Most points sent for a chart: readings are averaged per bucket above that. */
const MAX_POINTS = 600;
/** Gaps longer than this (monitor stopped) do not count as time outside the thresholds. */
const MAX_GAP_MS = 1000;
const HOUR_MS = 3_600_000;

export interface Stats {
  min: number | null;
  max: number | null;
  avg: number | null;
  /** Time spent outside the current thresholds. */
  outsideMs: number;
}

/** Read-only history of one monitor, from the database, for the patient detail screen. */
@Injectable()
export class HistoryService {
  constructor(private readonly db: DataSource) {}

  async history(deviceId: string, minutes: number) {
    const monitor = await this.db.getRepository(Monitor).findOneBy({ id: deviceId });
    if (!monitor) throw new NotFoundException(`Unknown monitor ${deviceId}`);
    const now = Date.now();
    const from = new Date(now - minutes * 60_000);
    const hourAgo = new Date(now - HOUR_MS);
    const bucketMs = Math.max(200, Math.round((minutes * 60_000) / MAX_POINTS));
    const threshold = (p: Parameter, o: Operator) =>
      monitor.thresholds.find((t) => t.parameter === p && t.operator === o)?.value ?? null;

    const [points, [stats], alerts, commands] = await Promise.all([
      this.db.query<{ t: number; spo2: number | null; temperature: number | null }[]>(
        `select extract(epoch from date_bin(make_interval(secs => $3), "timestamp", 'epoch'::timestamptz)) * 1000 as t,
                round(avg(spo2), 1)::float8 as spo2,
                round(avg(temperature), 2)::float8 as temperature
           from vital_reading
          where "deviceId" = $1 and "timestamp" >= $2
          group by 1 order by 1`,
        [deviceId, from, bucketMs / 1000],
      ),
      this.db.query<Record<string, number | null>[]>(
        `with r as (
           select spo2, temperature::float8 as temperature,
                  least(extract(epoch from lead("timestamp") over (order by "timestamp") - "timestamp") * 1000, $7) as dt
             from vital_reading
            where "deviceId" = $1 and "timestamp" >= $2)
         select min(spo2)::float8 as spo2_min, max(spo2)::float8 as spo2_max, avg(spo2)::float8 as spo2_avg,
                min(temperature) as temp_min, max(temperature) as temp_max, avg(temperature) as temp_avg,
                coalesce(sum(dt) filter (where spo2 < $3::float8 or spo2 > $4::float8), 0)::float8 as spo2_out,
                coalesce(sum(dt) filter (where temperature < $5::float8 or temperature > $6::float8), 0)::float8 as temp_out
           from r`,
        [deviceId, from, threshold('spo2', 'lt'), threshold('spo2', 'gt'), threshold('temperature', 'lt'), threshold('temperature', 'gt'), MAX_GAP_MS],
      ),
      this.db
        .getRepository(Alert)
        .createQueryBuilder('a')
        .where('a.deviceId = :deviceId', { deviceId })
        .andWhere('(a.clearedAt IS NULL OR a.clearedAt >= :hourAgo OR a.raisedAt >= :hourAgo)', { hourAgo })
        .getMany(),
      this.db.getRepository(CommandLog).find({
        where: { target: In([deviceId, 'all']), sentAt: MoreThanOrEqual(hourAgo) },
        order: { sentAt: 'ASC' },
      }),
    ]);

    alerts.sort((a, b) => start(a) - start(b));
    return {
      from: from.toISOString(),
      to: new Date(now).toISOString(),
      bucketMs,
      points: points.map((p) => ({ t: Number(p.t), spo2: p.spo2, temperature: p.temperature })),
      stats: {
        spo2: toStats(stats, 'spo2'),
        temperature: toStats(stats, 'temp'),
      } satisfies Record<Parameter, Stats>,
      alerts: await Promise.all(alerts.map(async (a) => Object.assign(a, { missing: await this.missing(a) }))),
      commands,
    };
  }

  /** Alarm history: one page, plus the number of alarms for each filter. */
  async alerts(q: AlertsQuery) {
    const { where, params } = alertScope(q);
    const [counts] = await this.db.query<Record<AlertFilter, number>[]>(
      `select count(*)::int as "all",
              count(*) filter (where "clearedAt" is null)::int as active,
              count(*) filter (where severity = 'critical')::int as critical,
              count(*) filter (where type = 'technical')::int as technical
         from alert where ${where}`,
      params,
    );
    const items = await this.db.query<AlertRow[]>(
      `${ALERT_SELECT} where ${where} and ${FILTER_SQL[q.filter]} ${ALERT_ORDER}
        limit $${params.length + 1} offset $${params.length + 2}`,
      [...params, q.pageSize, (q.page - 1) * q.pageSize],
    );
    return { counts, total: counts[q.filter], page: q.page, pageSize: q.pageSize, items };
  }

  /** Same alarms as a CSV file (semicolon separated, for French spreadsheets). */
  async alertsCsv(q: AlertsQuery): Promise<string> {
    const { where, params } = alertScope(q);
    const rows = await this.db.query<AlertRow[]>(
      `${ALERT_SELECT} where ${where} and ${FILTER_SQL[q.filter]} ${ALERT_ORDER} limit ${MAX_EXPORT_ROWS}`,
      params,
    );
    const header = [
      'État', 'Début', 'Fin', 'Durée (s)', 'Moniteur', 'Patient', 'Paramètre', 'Type', 'Gravité',
      'Valeur', 'Opérateur', 'Seuil', 'Acquittée par', 'Acquittée à', 'Motif',
    ];
    const lines = rows.map((a) => [
      a.clearedAt ? 'Terminée' : 'Active',
      localTime(a.start),
      localTime(a.clearedAt),
      a.clearedAt ? Math.round((a.clearedAt.getTime() - a.start.getTime()) / 1000) : '',
      a.deviceId,
      a.patientId,
      a.parameter === 'spo2' ? 'SpO2' : 'Température',
      a.type === 'technical' ? 'Technique' : 'Seuil',
      a.severity === 'critical' ? 'Critique' : 'Avertissement',
      decimal(a.value),
      a.operator ?? '',
      decimal(a.threshold),
      a.acknowledgedBy ?? '',
      localTime(a.acknowledgedAt),
      a.acknowledgeReason ?? '',
    ]);
    // BOM so Excel reads UTF-8 accents.
    return '\uFEFF' + [header, ...lines].map((cells) => cells.map(csvCell).join(';')).join('\r\n') + '\r\n';
  }

  /** For a disconnected probe: the sequences that arrived without a value. */
  private async missing(a: Alert): Promise<{ from: number; to: number } | null> {
    if (a.type !== 'technical' || !a.raisedAt) return null;
    const column = a.parameter === 'spo2' ? 'spo2' : 'temperature'; // never user input
    const [row] = await this.db.query<{ from: number | null; to: number | null }[]>(
      `select min(sequence) as "from", max(sequence) as "to" from vital_reading
        where "deviceId" = $1 and "timestamp" between $2 and $3 and ${column} is null`,
      [a.deviceId, a.raisedAt, a.clearedAt ?? new Date()],
    );
    return row?.from == null || row.to == null ? null : { from: row.from, to: row.to };
  }
}

const MAX_EXPORT_ROWS = 10_000;
const ALERT_SELECT = `select *, coalesce("raisedAt", "receivedAt") as start from alert`;
// Active alarms first, then the most recent.
const ALERT_ORDER = `order by ("clearedAt" is null) desc, start desc`;
const FILTER_SQL: Record<AlertFilter, string> = {
  all: 'true',
  active: '"clearedAt" is null',
  critical: `severity = 'critical'`,
  technical: `type = 'technical'`,
};

type AlertRow = Alert & { start: Date };

/** Alarms that started in the period, plus every alarm still active. */
function alertScope(q: AlertsQuery): { where: string; params: unknown[] } {
  const from = q.from ? new Date(q.from) : startOfToday();
  const params: unknown[] = [from];
  let where = `("clearedAt" is null or coalesce("raisedAt", "receivedAt") >= $1)`;
  if (q.deviceId) {
    params.push(q.deviceId);
    where += ` and "deviceId" = $2`;
  }
  return { where, params };
}

function startOfToday(): Date {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

/** "2026-12-19 14:31:25" in the server's time zone. */
function localTime(d: Date | null): string {
  return d ? d.toLocaleString('sv-SE') : '';
}

function decimal(n: number | null): string {
  return n === null ? '' : String(n).replace('.', ',');
}

/** Quotes a CSV cell, and neutralises text a spreadsheet would run as a formula. */
export function csvCell(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[;"\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const start = (a: Alert) => (a.raisedAt ?? a.receivedAt).getTime();

function toStats(row: Record<string, number | null> | undefined, prefix: 'spo2' | 'temp'): Stats {
  return {
    min: row?.[`${prefix}_min`] ?? null,
    max: row?.[`${prefix}_max`] ?? null,
    avg: row?.[`${prefix}_avg`] ?? null,
    outsideMs: row?.[`${prefix}_out`] ?? 0,
  };
}
