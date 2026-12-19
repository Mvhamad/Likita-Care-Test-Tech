import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { Command, Operator, Parameter, ScenarioName, Threshold } from '@starter/contracts';

@Entity('patient')
export class Patient {
  /** Simulator patient id, e.g. PAT-0001 */
  @PrimaryColumn()
  id: string;

  // Not sent by the simulator: filled in by the care team (null = not shown).
  @Column({ type: 'smallint', nullable: true })
  ageYears: number | null;

  /** Weeks of amenorrhea (SA). */
  @Column({ type: 'smallint', nullable: true })
  gestationalWeeks: number | null;

  /** Number of pregnancies (G) and births (P), shown as G2P1. */
  @Column({ type: 'smallint', nullable: true })
  gravida: number | null;

  @Column({ type: 'smallint', nullable: true })
  para: number | null;

  @Column({ type: 'timestamptz', nullable: true })
  admittedAt: Date | null;

  /** Midwife in charge, e.g. "H. Issa". */
  @Column({ type: 'varchar', nullable: true })
  midwife: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  firstSeenAt: Date;
}

@Entity('monitor')
export class Monitor {
  /** Simulator device id, e.g. MON-001 */
  @PrimaryColumn()
  id: string;

  @Column()
  patientId: string;

  @ManyToOne(() => Patient)
  @JoinColumn({ name: 'patientId' })
  patient?: Patient;

  /** Null until the first vitals message (an alarm can arrive first). */
  @Column({ type: 'varchar', nullable: true })
  scenario: ScenarioName | null;

  // State loaded from the simulator (GET /monitors).
  /** False after a stop command. */
  @Column({ default: true })
  running: boolean;

  @Column({ default: true })
  spo2Enabled: boolean;

  @Column({ default: true })
  temperatureEnabled: boolean;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  thresholds: Threshold[];

  @Column({ type: 'timestamptz', nullable: true })
  syncedAt: Date | null;

  /** When the monitor was found stopped; null while it runs. */
  @Column({ type: 'timestamptz', nullable: true })
  stoppedAt: Date | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

@Entity('vital_reading')
@Index(['deviceId', 'timestamp'])
export class VitalReading {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' })
  id: string;

  @Column()
  deviceId: string;

  @ManyToOne(() => Monitor)
  @JoinColumn({ name: 'deviceId' })
  monitor?: Monitor;

  @Column()
  patientId: string;

  @Column()
  sequence: number;

  @Column({ type: 'timestamptz' })
  timestamp: Date;

  /** Null when the parameter is disabled or the probe is disconnected. */
  @Column({ type: 'smallint', nullable: true })
  spo2: number | null;

  @Column({ type: 'numeric', precision: 4, scale: 1, nullable: true, transformer: numeric() })
  temperature: number | null;
}

@Entity('alert')
@Index(['deviceId', 'raisedAt'])
export class Alert {
  /** The simulator alertId, shared by the raised and the cleared message. */
  @PrimaryColumn('uuid')
  id: string;

  @Column()
  deviceId: string;

  @ManyToOne(() => Monitor)
  @JoinColumn({ name: 'deviceId' })
  monitor?: Monitor;

  @Column()
  patientId: string;

  @Column({ type: 'varchar' })
  type: 'threshold' | 'technical';

  @Column({ type: 'varchar' })
  severity: 'critical' | 'warning';

  @Column({ type: 'varchar' })
  parameter: Parameter;

  @Column({ type: 'varchar', nullable: true })
  operator: Operator | null;

  @Column({ type: 'real', nullable: true })
  threshold: number | null;

  /** Value that raised the alarm. */
  @Column({ type: 'real', nullable: true })
  value: number | null;

  @Column()
  message: string;

  /** Null when the API only received the cleared message (it was down when the alarm started). */
  @Column({ type: 'timestamptz', nullable: true })
  raisedAt: Date | null;

  /** Null while the alarm is active. */
  @Column({ type: 'timestamptz', nullable: true })
  clearedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  receivedAt: Date;

  /** Set when a caregiver acknowledges the alarm. */
  @Column({ type: 'timestamptz', nullable: true })
  acknowledgedAt: Date | null;

  @Column({ type: 'varchar', nullable: true })
  acknowledgedBy: string | null;

  @Column({ type: 'varchar', nullable: true })
  acknowledgeReason: string | null;
}

@Entity('command_log')
@Index(['target', 'sentAt'])
export class CommandLog {
  @PrimaryGeneratedColumn('identity', { type: 'bigint' })
  id: string;

  /** A device id, or 'all' for a broadcast. */
  @Column()
  target: string;

  @Column({ type: 'jsonb' })
  payload: Command;

  @CreateDateColumn({ type: 'timestamptz' })
  sentAt: Date;

  /** When the simulator state showed the command applied; null if it never did (within 3 s). */
  @Column({ type: 'timestamptz', nullable: true })
  confirmedAt: Date | null;
}

// pg returns numeric columns as strings.
function numeric() {
  return {
    to: (v: number | null) => v,
    from: (v: string | null) => (v === null ? null : Number(v)),
  };
}

export const MONITORING_ENTITIES = [Patient, Monitor, VitalReading, Alert, CommandLog];
