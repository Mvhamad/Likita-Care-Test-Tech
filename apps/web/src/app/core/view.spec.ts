import type { ActiveAlert, MonitorState } from './monitoring.store';
import { alertTitle, bedOf, formatAgo, formatDuration, formatNumber, parseThreshold, statusOf } from './view';

const monitor = (over: Partial<MonitorState> = {}): MonitorState => ({
  deviceId: 'MON-002',
  patientId: 'PAT-0002',
  ageYears: null,
  gestationalWeeks: null,
  gravida: null,
  para: null,
  admittedAt: null,
  midwife: null,
  scenario: 'normal',
  running: true,
  stoppedAt: null,
  thresholds: [],
  receivedAt: null,
  spo2At: null,
  temperatureAt: null,
  lostMessages: 0,
  pendingCommand: false,
  spo2Enabled: true,
  temperatureEnabled: true,
  sequence: null,
  spo2: 97,
  temperature: 37.1,
  history: [],
  alerts: [],
  ...over,
});

const alert = (over: Partial<ActiveAlert> = {}): ActiveAlert => ({
  id: 'a',
  deviceId: 'MON-002',
  type: 'threshold',
  severity: 'critical',
  parameter: 'spo2',
  operator: 'lt',
  threshold: 90,
  since: 0,
  acknowledged: false,
  ...over,
});

describe('view', () => {
  it('ranks a critical alarm above a technical alert and a stopped monitor', () => {
    const technical = alert({ type: 'technical', severity: 'warning' });
    expect(statusOf(monitor({ running: false, alerts: [technical, alert()] }))).toBe('alarm');
    expect(statusOf(monitor({ running: false, alerts: [technical] }))).toBe('technical');
    expect(statusOf(monitor({ running: false }))).toBe('stopped');
    expect(statusOf(monitor())).toBe('stable');
  });

  it('formats like the mockups', () => {
    const nbsp = (s: string) => s.replace(/\s/g, ' ');
    const title = (...args: Parameters<typeof alertTitle>) => nbsp(alertTitle(...args));
    expect(formatNumber(37.1, 1)).toBe('37,1');
    expect(nbsp(formatNumber(1284))).toBe('1 284');
    expect(formatDuration(42_000)).toBe('00:42');
    expect(formatDuration(3_725_000)).toBe('1:02:05');
    expect(formatAgo(0)).toBe('1 s');
    expect(formatAgo(1200)).toBe('2 s');
    expect(formatAgo(6 * 60_000)).toBe('6 min');
    expect(bedOf('MON-004')).toBe(4);
    expect(title(alert(), 86)).toBe('SpO2 86 % < 90 %');
    expect(title(alert({ parameter: 'temperature', operator: 'gt', threshold: 38.5 }), 39.6)).toBe(
      'Température 39,6 °C > 38,5 °C',
    );
    expect(title(alert({ parameter: 'temperature', operator: 'lt', threshold: 35 }), 33.5)).toBe(
      'Température 33,5 °C < 35 °C',
    );
    expect(alertTitle(alert({ type: 'technical' }), null)).toBe('Capteur SpO2 débranché');
  });
});

describe('parseThreshold', () => {
  it('reads French and English decimals, empty means no threshold', () => {
    expect(parseThreshold('temperature', '35,5 °C')).toBe(35.5);
    expect(parseThreshold('temperature', '38.46')).toBe(38.5);
    expect(parseThreshold('spo2', ' 92 % ')).toBe(92);
    expect(parseThreshold('spo2', '')).toBeNull();
  });

  it('rejects text and out-of-range values', () => {
    expect(parseThreshold('spo2', 'abc')).toBeUndefined();
    expect(parseThreshold('spo2', '120')).toBeUndefined();
    expect(parseThreshold('temperature', '20')).toBeUndefined();
  });
});
