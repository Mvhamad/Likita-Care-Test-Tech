import {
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
import { IsNull, Not, Repository } from 'typeorm';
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

interface LatestVitals {
  message: VitalsMessage;
  receivedAt: Date;
}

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
  private readonly latest = new Map<string, LatestVitals>();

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
      else if (topic.endsWith('/alerts') && isAlert(message)) await this.saveAlert(message);
      else this.logger.warn(`Ignored malformed message on ${topic}`);
    } catch (err) {
      this.logger.error(`Could not save message from ${topic}`, (err as Error).stack);
    }
  }

  private async saveVitals(m: VitalsMessage): Promise<void> {
    this.latest.set(m.deviceId, { message: m, receivedAt: new Date() });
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
      const url = this.config.get<string>('SIMULATOR_HTTP_URL') ?? 'http://localhost:8080';
      const res = await fetch(`${url}/monitors`, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error(`GET /monitors returned ${res.status}`);
      const states: unknown = await res.json();
      if (!Array.isArray(states)) throw new Error('GET /monitors did not return a list');
      for (const state of states) {
        if (isMonitorState(state)) await this.saveMonitorState(state, startedAt);
        else this.logger.warn('Ignored malformed monitor state');
      }
    } catch (err) {
      this.logger.warn(`Could not load the monitor state: ${(err as Error).message}`);
    } finally {
      this.syncing = false;
    }
  }

  private async saveMonitorState(s: MonitorState, fetchedAt: Date): Promise<void> {
    await this.saveMonitor(s.deviceId, s.patientId, s.scenario);
    await this.monitors.update(s.deviceId, {
      running: s.running,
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
      const latest = this.latest.get(s.deviceId)?.message[parameter];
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
    await this.client.publishAsync(topic, JSON.stringify(command), { qos: 1 });
    await this.commands.insert({ target, payload: command });
    // Save the new settings once the simulator has applied the command.
    setTimeout(() => void this.syncFromSimulator(), 1000).unref();
  }

  async overview() {
    const [monitors, activeAlerts] = await Promise.all([
      this.monitors.find({ order: { id: 'ASC' } }),
      this.alerts.find({ where: { clearedAt: IsNull() }, order: { raisedAt: 'DESC' } }),
    ]);
    const now = Date.now();
    return monitors.map((m) => {
      const latest = this.latest.get(m.id);
      return {
        deviceId: m.id,
        patientId: m.patientId,
        scenario: m.scenario,
        running: m.running,
        enabled: { spo2: m.spo2Enabled, temperature: m.temperatureEnabled },
        thresholds: m.thresholds,
        syncedAt: m.syncedAt,
        online: !!latest && now - latest.receivedAt.getTime() < ONLINE_WITHIN_MS,
        lastVitals: latest
          ? {
              sequence: latest.message.sequence,
              timestamp: latest.message.timestamp,
              spo2: latest.message.spo2?.value ?? null,
              temperature: latest.message.temperature?.value ?? null,
            }
          : null,
        activeAlerts: activeAlerts.filter((a) => a.deviceId === m.id),
      };
    });
  }
}

/** One entry of the simulator GET /monitors response. */
interface MonitorState {
  deviceId: string;
  patientId: string;
  running: boolean;
  scenario: ScenarioName;
  enabled: { spo2: boolean; temperature: boolean };
  thresholds: Threshold[];
  /** e.g. "spo2:lt" for a threshold alarm, "spo2:sensor" for a disconnected probe */
  activeAlarms: string[];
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
