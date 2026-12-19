/**
 * Message formats of the monitor simulator.
 * Source of truth: the simulator README. All payloads are JSON, published with QoS 1.
 */

export declare const TOPIC_PREFIX: 'monitors';

export declare const topics: {
  /** Simulator -> you: one VitalsMessage every 200 ms per monitor. */
  vitals(deviceId: string): `monitors/${string}/vitals`;
  /** Simulator -> you: one AlertMessage when an alarm is raised or cleared. */
  alerts(deviceId: string): `monitors/${string}/alerts`;
  /** You -> simulator: one Command for a single monitor. */
  commands(deviceId: string): `monitors/${string}/commands`;
  /** You -> simulator: one Command for every monitor. */
  readonly broadcastCommands: 'monitors/all/commands';
  readonly allVitals: 'monitors/+/vitals';
  readonly allAlerts: 'monitors/+/alerts';
};

export type Parameter = 'spo2' | 'temperature';
export declare const PARAMETERS: readonly Parameter[];

/** lt = lower than, gt = greater than */
export type Operator = 'lt' | 'gt';

export type ScenarioName = 'normal' | 'desaturation' | 'fever' | 'hypothermia' | 'sensor-disconnected';
export declare const SCENARIOS: readonly ScenarioName[];

export interface Measurement {
  value: number;
  /** '%' for spo2, '°C' for temperature */
  unit: string;
}

/** Published every 200 ms on monitors/{deviceId}/vitals */
export interface VitalsMessage {
  deviceId: string;
  patientId: string;
  /** Increments by 1 for each vitals message of this device: use it to detect gaps. */
  sequence: number;
  /** ISO 8601 */
  timestamp: string;
  scenario: ScenarioName;
  /** null when the parameter is disabled or the probe is disconnected */
  spo2: Measurement | null;
  temperature: Measurement | null;
}

/** Published on monitors/{deviceId}/alerts when an alarm starts (raised) or ends (cleared) */
export interface AlertMessage {
  /** Same alertId for the raised and the cleared message of one alarm. */
  alertId: string;
  deviceId: string;
  patientId: string;
  timestamp: string;
  /** threshold = a value crossed a threshold, technical = probe disconnected */
  type: 'threshold' | 'technical';
  state: 'raised' | 'cleared';
  severity: 'critical' | 'warning';
  parameter: Parameter;
  /** threshold alerts only */
  operator?: Operator;
  threshold?: number;
  value: number | null;
  message: string;
}

export interface Threshold {
  parameter: Parameter;
  operator: Operator;
  value: number;
}

/** Payloads accepted on monitors/{deviceId}/commands and monitors/all/commands */
export type Command =
  | { command: 'start' }
  | { command: 'stop' }
  | { command: 'set-parameters'; spo2?: boolean; temperature?: boolean }
  | { command: 'set-threshold'; parameter: Parameter; operator: Operator; value: number }
  | { command: 'remove-threshold'; parameter: Parameter; operator: Operator }
  | { command: 'set-scenario'; scenario: ScenarioName };
