import { MonitoringService, isApplied } from './monitoring.service.js';

// Fake repositories that record what would be written.
function setup(alertUpdateAffected = 0, activeAlerts: unknown[] = []) {
  const written: Record<string, unknown[]> = { patient: [], monitor: [], vitals: [], alert: [] };
  const updated: { name: string; where: unknown; set: unknown }[] = [];
  const repo = (name: string) => ({
    createQueryBuilder: () => {
      // Behaves like a primary key on `id`: with orIgnore, a row whose id exists is skipped.
      let row: { id?: unknown } = {};
      let ignore = false;
      const qb = {
        insert: () => qb,
        values: (v: { id?: unknown }) => ((row = v), qb),
        orIgnore: () => ((ignore = true), qb),
        execute: async () => {
          const exists = row.id !== undefined && written[name].some((r) => (r as { id?: unknown }).id === row.id);
          if (exists && !ignore) throw new Error('duplicate key');
          if (!exists) written[name].push(row);
        },
      };
      return qb;
    },
    upsert: async (v: unknown) => void written[name].push(v),
    update: async (where: unknown, set: unknown) => {
      updated.push({ name, where, set });
      return { affected: alertUpdateAffected };
    },
    insert: async (rows: unknown) => void written[name].push(...[rows].flat()),
    findBy: async () => activeAlerts,
    findOneBy: async () => null,
  });
  const service = new MonitoringService(
    { get: () => undefined } as any,
    repo('patient') as any,
    repo('monitor') as any,
    repo('vitals') as any,
    repo('alert') as any,
    repo('command') as any,
  );
  return { service, written, updated };
}

const send = (s: MonitoringService, topic: string, body: unknown) =>
  s.handleMessage(topic, Buffer.from(JSON.stringify(body)));

const vitals = {
  deviceId: 'MON-002',
  patientId: 'PAT-0002',
  sequence: 7,
  timestamp: '2026-12-08T13:38:42.644Z',
  scenario: 'desaturation',
  spo2: { value: 95, unit: '%' },
  temperature: null,
};

const cleared = {
  alertId: '4f8f5ce0-a03a-42c3-b322-23e9a6bb63d3',
  deviceId: 'MON-002',
  patientId: 'PAT-0002',
  timestamp: '2026-12-08T13:38:46.647Z',
  type: 'threshold',
  state: 'cleared',
  severity: 'critical',
  parameter: 'spo2',
  operator: 'lt',
  threshold: 90,
  value: 91,
  message: 'SpO2 91 % >= 90 %',
};

describe('MonitoringService', () => {
  it('buffers vitals, saves the monitor once, and writes them on flush', async () => {
    const { service, written } = setup();
    await send(service, 'monitors/MON-002/vitals', vitals);
    await send(service, 'monitors/MON-002/vitals', { ...vitals, sequence: 8 });
    expect(written.monitor).toEqual([{ id: 'MON-002', patientId: 'PAT-0002', scenario: 'desaturation' }]);
    expect(written.vitals).toHaveLength(0);
    await service.flush();
    expect(written.vitals).toMatchObject([
      { sequence: 7, spo2: 95, temperature: null },
      { sequence: 8 },
    ]);
  });

  it('stores a message received twice only once', async () => {
    const { service, written } = setup();
    await send(service, 'monitors/MON-002/vitals', vitals);
    await send(service, 'monitors/MON-002/vitals', vitals); // redelivered right away
    await send(service, 'monitors/MON-002/vitals', { ...vitals, sequence: 8, timestamp: '2026-12-08T13:38:42.844Z' });
    await send(service, 'monitors/MON-002/vitals', vitals); // redelivered after a newer one
    const raised = { ...cleared, state: 'raised', value: 88, timestamp: '2026-12-08T13:38:44.000Z' };
    await send(service, 'monitors/MON-002/alerts', raised);
    await send(service, 'monitors/MON-002/alerts', raised);
    await service.flush();
    expect(written.vitals.map((v) => (v as { sequence: number }).sequence)).toEqual([7, 8]);
    expect(written.alert).toHaveLength(1);
  });

  it('keeps readings after a simulator restart resets the sequence', async () => {
    const { service, written } = setup();
    await send(service, 'monitors/MON-002/vitals', { ...vitals, sequence: 500 });
    await send(service, 'monitors/MON-002/vitals', { ...vitals, sequence: 1, timestamp: '2026-12-08T13:40:00.000Z' });
    await service.flush();
    expect(written.vitals).toHaveLength(2);
  });

  it('keeps a cleared alarm whose raised message was missed', async () => {
    const { service, written } = setup(0);
    await send(service, 'monitors/MON-002/alerts', cleared);
    expect(written.alert).toMatchObject([{ id: cleared.alertId, raisedAt: null, clearedAt: new Date(cleared.timestamp) }]);
  });

  it('only updates an alarm it already has', async () => {
    const { service, written } = setup(1);
    await send(service, 'monitors/MON-002/alerts', cleared);
    expect(written.alert).toHaveLength(0);
  });

  it('ignores malformed messages', async () => {
    const { service, written } = setup();
    await send(service, 'monitors/MON-002/vitals', { ...vitals, sequence: 'x' });
    await send(service, 'monitors/MON-002/alerts', { ...cleared, alertId: 'not-a-uuid' });
    await service.handleMessage('monitors/MON-002/vitals', Buffer.from('{oops'));
    await service.flush();
    expect(Object.values(written).flat()).toHaveLength(0);
  });
});

describe('MonitoringService.syncFromSimulator', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves the monitor state, clears alarms that ended and adds the ones it missed', async () => {
    const stale = { id: 'a1', parameter: 'spo2', type: 'threshold', operator: 'lt', receivedAt: new Date(0) };
    const kept = { id: 'a2', parameter: 'spo2', type: 'technical', operator: null, receivedAt: new Date(0) };
    const { service, written, updated } = setup(0, [stale, kept]);
    const state = {
      deviceId: 'MON-004',
      patientId: 'PAT-0004',
      running: false,
      scenario: 'fever',
      enabled: { spo2: true, temperature: true },
      thresholds: [{ parameter: 'temperature', operator: 'gt', value: 38.5 }],
      activeAlarms: ['temperature:gt', 'spo2:sensor'],
    };
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify([state])));

    await service.syncFromSimulator();

    expect(updated).toContainEqual(
      expect.objectContaining({ name: 'monitor', where: 'MON-004', set: expect.objectContaining({ running: false }) }),
    );
    expect(updated.filter((u) => u.name === 'alert').map((u) => u.where)).toEqual(['a1']);
    expect(written.alert).toMatchObject([
      { type: 'threshold', parameter: 'temperature', operator: 'gt', threshold: 38.5, message: 'Temperature > 38.5 °C', raisedAt: null },
    ]);
  });

  it('keeps going when the simulator is down', async () => {
    const { service, written } = setup();
    vi.stubGlobal('fetch', async () => {
      throw new Error('ECONNREFUSED');
    });
    await service.syncFromSimulator();
    expect(Object.values(written).flat()).toHaveLength(0);
  });
});

describe('isApplied', () => {
  const state = {
    deviceId: 'MON-001',
    patientId: 'PAT-0001',
    running: true,
    scenario: 'normal' as const,
    enabled: { spo2: true, temperature: false },
    thresholds: [{ parameter: 'spo2' as const, operator: 'lt' as const, value: 90 }],
    activeAlarms: [],
  };

  it('compares the monitor state with the command', () => {
    expect(isApplied(state, { command: 'set-threshold', parameter: 'spo2', operator: 'lt', value: 90 })).toBe(true);
    expect(isApplied(state, { command: 'set-threshold', parameter: 'spo2', operator: 'lt', value: 92 })).toBe(false);
    expect(isApplied(state, { command: 'remove-threshold', parameter: 'temperature', operator: 'gt' })).toBe(true);
    expect(isApplied(state, { command: 'stop' })).toBe(false);
    expect(isApplied(state, { command: 'set-parameters', temperature: false })).toBe(true);
  });
});
