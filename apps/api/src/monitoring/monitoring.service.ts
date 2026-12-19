import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { connect, type MqttClient } from 'mqtt';
import { randomUUID } from 'node:crypto';
import { IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { Subject } from 'rxjs';
import {
  topics,
  type AlertMessage,
  type Command,
  type Operator,
  type Parameter,
  type ScenarioName,
  type Threshold,
  type VitalsMessage,
} from '@starter/contracts';
import { Alert, CommandLog, Monitor, Patient, VitalReading } from './entities.js';

const FLUSH_INTERVAL_MS = 1000;
// ponytail: in-memory buffer, ~5 min of 5 monitors at 5 msg/s. Readings beyond that are dropped
// while the database is down; use a durable queue if no reading may ever be lost.
const MAX_BUFFERED_READINGS = 7500;
const ONLINE_WITHIN_MS = 2000;
const SYNC_INTERVAL_MS = 30_000;
const CONFIRM_TIMEOUT_MS = 3000;
const CONFIRM_POLL_MS = 50;

const HISTORY_MS = 60_000;

/** Live state of one monitor, kept in memory for the screens. */
interface LiveMonitor {
  message: VitalsMessage;
  receivedAt: number;
  /** Last time each parameter had a value (null = never since the API started). */
  spo2At: number | null;
  temperatureAt: number | null;
  /** Messages missing from the sequence since the API started. */
  lost: number;
  /** Last minute of readings, for the sparklines. */
  history: { t: number; spo2: number | null; temperature: number | null }[];
}

/** Server-sent events: each vitals message, and 'changed' when alarms or monitor state change. */
export type StreamEvent = { type: 'vitals'; data: VitalsMessage } | { type: 'changed'; data: '' };

@Injectable()
export class MonitoringService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MonitoringService.name);
  private client?: MqttClient;
  private flushTimer?: NodeJS.Timeout;
  private syncTimer?: NodeJS.Timeout;
  private syncing = false;
  private flushing = false;
  private buffer: Partial<VitalReading>[] = [];
  /** Last monitor row saved, to write it only when the patient or the scenario changes. */
  private readonly savedMonitors = new Map<
    string,
    { patientId: string; scenario?: ScenarioName; saved: Promise<void> }
  >();
  private readonly live = new Map<string, LiveMonitor>();
  private readonly events = new Subject<StreamEvent>();
  readonly events$ = this.events.asObservable();

  constructor(
    private readonly config: ConfigService,
    @InjectRepository(Patient) private readonly patients: Repository<Patient>,
    @InjectRepository(Monitor) private readonly monitors: Repository<Monitor>,
    @InjectRepository(VitalReading) private readonly vitals: Repository<VitalReading>,
    @InjectRepository(Alert) private readonly alerts: Repository<Alert>,
    @InjectRepository(CommandLog) private readonly commands: Repository<CommandLog>,
  ) {}

  onModuleInit(): void {
    const url = this.config.get<string>('MQTT_URL') ?? 'mqtt://localhost:1883';
    // Non-blocking: the API starts even if the broker is down, and mqtt.js reconnects and resubscribes.
    this.client = connect(url, { reconnectPeriod: 2000 });
    this.client.subscribe([topics.allVitals, topics.allAlerts], { qos: 1 });
    this.client.on('connect', () => {
      this.logger.log(`Connected to ${url}`);
      // Alarms raised or cleared while we were not connected are only visible in the monitor state.
      void this.syncFromSimulator();
    });
    this.client.on('error', (err) => this.logger.warn(`MQTT error: ${err.message}`));
    this.client.on('message', (topic, payload) => void this.handleMessage(topic, payload));
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.syncTimer = setInterval(() => void this.syncFromSimulator(), SYNC_INTERVAL_MS);
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.flushTimer);
    clearInterval(this.syncTimer);
    await this.client?.endAsync();
    await this.flush();
  }

  async handleMessage(topic: string, payload: Buffer): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(payload.toString());
    } catch {
      this.logger.warn(`Ignored non-JSON message on ${topic}`);
      return;
    }
    try {
      if (topic.endsWith('/vitals') && isVitals(message)) await this.saveVitals(message);
      else if (topic.endsWith('/alerts') && isAlert(message)) {
        await this.saveAlert(message);
        this.changed();
      }
      else this.logger.warn(`Ignored malformed message on ${topic}`);
    } catch (err) {
      this.logger.error(`Could not save message from ${topic}`, (err as Error).stack);
    }
  }

  private async saveVitals(m: VitalsMessage): Promise<void> {
    const prev = this.live.get(m.deviceId);
    // QoS 1 can deliver a message twice, even after newer ones: drop anything not newer than the last.
    // A simulator restart lowers the sequence but not the timestamp, so it still passes.
    if (prev && m.sequence <= prev.message.sequence && Date.parse(m.timestamp) <= Date.parse(prev.message.timestamp)) {
      return;
    }
    const now = Date.now();
    // A lower sequence means the simulator restarted: not a loss.
    const gap = prev ? Math.max(0, m.sequence - prev.message.sequence - 1) : 0;
    const history = prev?.history ?? [];
    const t = Date.parse(m.timestamp);
    history.push({ t, spo2: m.spo2?.value ?? null, temperature: m.temperature?.value ?? null });
    while (history[0].t < t - HISTORY_MS) history.shift();
    this.live.set(m.deviceId, {
      message: m,
      receivedAt: now,
      spo2At: m.spo2 ? now : (prev?.spo2At ?? null),
      temperatureAt: m.temperature ? now : (prev?.temperatureAt ?? null),
      lost: (prev?.lost ?? 0) + gap,
      history,
    });
    this.events.next({ type: 'vitals', data: m });
    await this.saveMonitor(m.deviceId, m.patientId, m.scenario);
    if (this.buffer.length >= MAX_BUFFERED_READINGS) {
      this.buffer.shift();
      this.logger.warn('Vitals buffer full: oldest reading dropped');
    }
    this.buffer.push({
      deviceId: m.deviceId,
      patientId: m.patientId,
      sequence: m.sequence,
      timestamp: new Date(m.timestamp),
      spo2: m.spo2?.value ?? null,
      temperature: m.temperature?.value ?? null,
    });
  }

  private async saveAlert(m: AlertMessage): Promise<void> {
    await this.saveMonitor(m.deviceId, m.patientId);
    const at = new Date(m.timestamp);
    // A monitor has at most one active alarm per parameter and kind: any other active one with the
    // same key is stale (missed message, or loaded from the monitor state without its alertId).
    const sameKey = {
      deviceId: m.deviceId,
      parameter: m.parameter,
      type: m.type,
      operator: m.type === 'technical' ? IsNull() : m.operator,
      clearedAt: IsNull(),
    };
    if (m.state === 'cleared') {
      const { affected } = await this.alerts.update({ id: m.alertId }, { clearedAt: at });
      if (affected) return;
      const { affected: loaded } = await this.alerts.update(sameKey, { clearedAt: at });
      if (loaded) return;
      // The raised message arrived while the API was down: keep the alarm anyway.
    } else {
      await this.alerts.update({ ...sameKey, id: Not(m.alertId) }, { clearedAt: at });
    }
    await this.alerts
      .createQueryBuilder()
      .insert()
      .values({
        id: m.alertId,
        deviceId: m.deviceId,
        patientId: m.patientId,
        type: m.type,
        severity: m.severity,
        parameter: m.parameter,
        operator: m.operator ?? null,
        threshold: m.threshold ?? null,
        value: m.value,
        message: m.message,
        raisedAt: m.state === 'raised' ? at : null,
        clearedAt: m.state === 'cleared' ? at : null,
      })
      .orIgnore() // QoS 1 can deliver the same message twice.
      .execute();
  }

  /** Creates the patient and the monitor, or updates the monitor when its patient or scenario changes. */
  private saveMonitor(id: string, patientId: string, scenario?: ScenarioName): Promise<void> {
    const known = this.savedMonitors.get(id);
    if (known && known.patientId === patientId && (!scenario || known.scenario === scenario)) {
      return known.saved;
    }
    const saved = (async () => {
      await this.patients.createQueryBuilder().insert().values({ id: patientId }).orIgnore().execute();
      await this.monitors.upsert({ id, patientId, ...(scenario && { scenario }) }, ['id']);
    })();
    const entry = { patientId, scenario: scenario ?? known?.scenario, saved };
    this.savedMonitors.set(id, entry);
    saved.catch(() => this.savedMonitors.get(id) === entry && this.savedMonitors.delete(id));
    return saved;
  }

  /** Loads the state of every monitor from the simulator and saves it: settings and active alarms. */
  async syncFromSimulator(): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    const startedAt = new Date();
    try {
      for (const state of await this.fetchStates()) await this.saveMonitorState(state, startedAt);
      this.changed();
    } catch (err) {
      this.logger.warn(`Could not load the monitor state: ${(err as Error).message}`);
    } finally {
      this.syncing = false;
    }
  }

  /** GET /monitors of the simulator, keeping only well-formed entries. */
  private async fetchStates(): Promise<MonitorState[]> {
    const url = this.config.get<string>('SIMULATOR_HTTP_URL') ?? 'http://localhost:8080';
    const res = await fetch(`${url}/monitors`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`GET /monitors returned ${res.status}`);
    const states: unknown = await res.json();
    if (!Array.isArray(states)) throw new Error('GET /monitors did not return a list');
    const valid = states.filter(isMonitorState);
    if (valid.length < states.length) this.logger.warn('Ignored malformed monitor state');
    return valid;
  }

  private async saveMonitorState(s: MonitorState, fetchedAt: Date): Promise<void> {
    await this.saveMonitor(s.deviceId, s.patientId, s.scenario);
    const current = await this.monitors.findOneBy({ id: s.deviceId });
    await this.monitors.update(s.deviceId, {
      running: s.running,
      stoppedAt: s.running ? null : (current?.stoppedAt ?? fetchedAt),
      spo2Enabled: s.enabled.spo2,
      temperatureEnabled: s.enabled.temperature,
      thresholds: s.thresholds,
      syncedAt: new Date(),
    });

    const saved = await this.alerts.findBy({ deviceId: s.deviceId, clearedAt: IsNull() });
    const active = new Set(s.activeAlarms);
    // ponytail: an alarm that ends between the GET and this insert stays active until the next sync (30 s).
    for (const alarm of saved) {
      // Skip alarms received after the GET: the state we read cannot know them yet.
      if (!active.has(alarmKey(alarm)) && alarm.receivedAt < fetchedAt) {
        await this.alerts.update(alarm.id, { clearedAt: fetchedAt });
      }
    }
    for (const key of active) {
      if (saved.some((a) => alarmKey(a) === key)) continue;
      const [parameter, kind] = key.split(':') as [Parameter, Operator | 'sensor'];
      const technical = kind === 'sensor';
      const threshold = technical
        ? null
        : (s.thresholds.find((t) => t.parameter === parameter && t.operator === kind)?.value ?? null);
      const latest = this.live.get(s.deviceId)?.message[parameter];
      await this.alerts.insert({
        id: randomUUID(), // the monitor state does not give the alertId
        deviceId: s.deviceId,
        patientId: s.patientId,
        type: technical ? 'technical' : 'threshold',
        severity: technical ? 'warning' : 'critical',
        parameter,
        operator: technical ? null : kind,
        threshold,
        value: latest?.value ?? null,
        message: alarmMessage(parameter, technical ? null : kind, threshold),
        raisedAt: null, // unknown: it started before we loaded it
        clearedAt: null,
      });
    }
  }

  async flush(): Promise<void> {
    if (this.flushing || this.buffer.length === 0) return;
    this.flushing = true;
    const batch = this.buffer;
    this.buffer = [];
    try {
      await this.vitals.insert(batch);
    } catch (err) {
      this.logger.error(`Could not save ${batch.length} vitals readings, will retry`, (err as Error).stack);
      this.buffer = [...batch, ...this.buffer].slice(-MAX_BUFFERED_READINGS);
    } finally {
      this.flushing = false;
    }
  }

  async sendCommand(target: string, command: Command): Promise<void> {
    if (target !== 'all' && !(await this.monitors.existsBy({ id: target }))) {
      throw new NotFoundException(`Unknown monitor ${target}`);
    }
    if (!this.client?.connected) throw new ServiceUnavailableException('MQTT broker unavailable');
    const topic = target === 'all' ? topics.broadcastCommands : topics.commands(target);
    const sentAt = new Date();
    await this.client.publishAsync(topic, JSON.stringify(command), { qos: 1 });
    const { identifiers } = await this.commands.insert({ target, payload: command, sentAt });
    this.changed();
    void this.confirmCommand(identifiers[0].id as string, target, command);
  }

  /**
   * The simulator does not acknowledge commands: watch its state until the command shows,
   * record when it did, then save the new settings.
   */
  private async confirmCommand(id: string, target: string, command: Command): Promise<void> {
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
    try {
      while (Date.now() < deadline) {
        const states = (await this.fetchStates()).filter((s) => target === 'all' || s.deviceId === target);
        if (states.length > 0 && states.every((s) => isApplied(s, command))) {
          await this.commands.update(id, { confirmedAt: new Date() });
          break;
        }
        await new Promise((r) => setTimeout(r, CONFIRM_POLL_MS));
      }
    } catch (err) {
      this.logger.warn(`Could not confirm command ${id}: ${(err as Error).message}`);
    }
    await this.syncFromSimulator();
  }

  async acknowledge(alertId: string, by: string, reason: string | null): Promise<void> {
    const { affected } = await this.alerts.update(
      { id: alertId, acknowledgedAt: IsNull() },
      { acknowledgedAt: new Date(), acknowledgedBy: by, acknowledgeReason: reason || null },
    );
    if (!affected) {
      if (await this.alerts.existsBy({ id: alertId })) throw new ConflictException('Alarm already acknowledged');
      throw new NotFoundException('Unknown alarm');
    }
    this.changed();
  }

  private changed(): void {
    this.events.next({ type: 'changed', data: '' });
  }

  async overview() {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const [monitors, activeAlerts, clearedToday, pending] = await Promise.all([
      this.monitors.find({ relations: { patient: true }, order: { id: 'ASC' } }),
      this.alerts.find({ where: { clearedAt: IsNull() }, order: { raisedAt: 'DESC' } }),
      this.alerts.countBy({ clearedAt: MoreThanOrEqual(startOfDay) }),
      // Commands still being confirmed (see confirmCommand).
      this.commands.findBy({ confirmedAt: IsNull(), sentAt: MoreThanOrEqual(new Date(Date.now() - CONFIRM_TIMEOUT_MS)) }),
    ]);
    const now = Date.now();
    const at = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
    return {
      serverTime: new Date(now).toISOString(),
      clearedToday,
      monitors: monitors.map((m) => {
        const live = this.live.get(m.id);
        return {
          deviceId: m.id,
          patientId: m.patientId,
          patient: {
            ageYears: m.patient?.ageYears ?? null,
            gestationalWeeks: m.patient?.gestationalWeeks ?? null,
            gravida: m.patient?.gravida ?? null,
            para: m.patient?.para ?? null,
            admittedAt: m.patient?.admittedAt ?? null,
            midwife: m.patient?.midwife ?? null,
          },
          scenario: m.scenario,
          running: m.running,
          stoppedAt: m.stoppedAt,
          enabled: { spo2: m.spo2Enabled, temperature: m.temperatureEnabled },
          thresholds: m.thresholds,
          syncedAt: m.syncedAt,
          pendingCommand: pending.some((c) => c.target === m.id || c.target === 'all'),
          online: !!live && now - live.receivedAt < ONLINE_WITHIN_MS,
          receivedAt: at(live?.receivedAt),
          spo2At: at(live?.spo2At),
          temperatureAt: at(live?.temperatureAt),
          lostMessages: live?.lost ?? 0,
          lastVitals: live
            ? {
                sequence: live.message.sequence,
                timestamp: live.message.timestamp,
                spo2: live.message.spo2?.value ?? null,
                temperature: live.message.temperature?.value ?? null,
              }
            : null,
          history: live?.history ?? [],
          activeAlerts: activeAlerts.filter((a) => a.deviceId === m.id),
        };
      }),
    };
  }
}

/** One entry of the simulator GET /monitors response. */
export interface MonitorState {
  deviceId: string;
  patientId: string;
  running: boolean;
  scenario: ScenarioName;
  enabled: { spo2: boolean; temperature: boolean };
  thresholds: Threshold[];
  /** e.g. "spo2:lt" for a threshold alarm, "spo2:sensor" for a disconnected probe */
  activeAlarms: string[];
}

/** True when the monitor state shows the effect of the command. */
export function isApplied(s: MonitorState, c: Command): boolean {
  const has = (p: Parameter, o: Operator) => s.thresholds.find((t) => t.parameter === p && t.operator === o);
  switch (c.command) {
    case 'start':
      return s.running;
    case 'stop':
      return !s.running;
    case 'set-scenario':
      return s.scenario === c.scenario;
    case 'set-parameters':
      return (c.spo2 === undefined || s.enabled.spo2 === c.spo2) && (c.temperature === undefined || s.enabled.temperature === c.temperature);
    case 'set-threshold':
      return has(c.parameter, c.operator)?.value === c.value;
    case 'remove-threshold':
      return !has(c.parameter, c.operator);
  }
}

const ALARM_KEY = /^(spo2|temperature):(lt|gt|sensor)$/;

function alarmKey(a: Alert): string {
  return `${a.parameter}:${a.type === 'technical' ? 'sensor' : a.operator}`;
}

function alarmMessage(parameter: Parameter, operator: Operator | null, threshold: number | null): string {
  const [label, unit] = parameter === 'spo2' ? ['SpO2', '%'] : ['Temperature', '°C'];
  if (!operator) return `${label} sensor disconnected`;
  return `${label} ${operator === 'lt' ? '<' : '>'} ${threshold ?? '?'} ${unit}`;
}

function isMonitorState(s: any): s is MonitorState {
  return (
    typeof s?.deviceId === 'string' &&
    typeof s.patientId === 'string' &&
    typeof s.running === 'boolean' &&
    typeof s.scenario === 'string' &&
    typeof s.enabled?.spo2 === 'boolean' &&
    typeof s.enabled.temperature === 'boolean' &&
    Array.isArray(s.thresholds) &&
    s.thresholds.every(
      (t: any) =>
        (t?.parameter === 'spo2' || t?.parameter === 'temperature') &&
        (t.operator === 'lt' || t.operator === 'gt') &&
        Number.isFinite(t.value),
    ) &&
    Array.isArray(s.activeAlarms) &&
    s.activeAlarms.every((k: unknown) => typeof k === 'string' && ALARM_KEY.test(k))
  );
}

// The broker is anonymous: check the shape of what arrives before saving it.
function isVitals(m: any): m is VitalsMessage {
  return (
    typeof m?.deviceId === 'string' &&
    typeof m.patientId === 'string' &&
    Number.isInteger(m.sequence) &&
    !Number.isNaN(Date.parse(m.timestamp)) &&
    typeof m.scenario === 'string' &&
    isMeasurement(m.spo2) &&
    isMeasurement(m.temperature)
  );
}

function isMeasurement(v: any): boolean {
  return v === null || (typeof v === 'object' && Number.isFinite(v.value));
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isAlert(m: any): m is AlertMessage {
  return (
    typeof m?.alertId === 'string' &&
    UUID.test(m.alertId) &&
    typeof m.deviceId === 'string' &&
    typeof m.patientId === 'string' &&
    !Number.isNaN(Date.parse(m.timestamp)) &&
    (m.state === 'raised' || m.state === 'cleared') &&
    typeof m.message === 'string'
  );
}
