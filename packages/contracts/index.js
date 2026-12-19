// Runtime helpers for the monitor simulator topics. Types are in index.d.ts.
export const TOPIC_PREFIX = 'monitors';

export const topics = {
  vitals: (deviceId) => `${TOPIC_PREFIX}/${deviceId}/vitals`,
  alerts: (deviceId) => `${TOPIC_PREFIX}/${deviceId}/alerts`,
  commands: (deviceId) => `${TOPIC_PREFIX}/${deviceId}/commands`,
  broadcastCommands: `${TOPIC_PREFIX}/all/commands`,
  /** Wildcard subscriptions for every monitor. */
  allVitals: `${TOPIC_PREFIX}/+/vitals`,
  allAlerts: `${TOPIC_PREFIX}/+/alerts`,
};

export const PARAMETERS = ['spo2', 'temperature'];
export const SCENARIOS = ['normal', 'desaturation', 'fever', 'hypothermia', 'sensor-disconnected'];
