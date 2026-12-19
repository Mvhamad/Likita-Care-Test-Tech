#!/usr/bin/env node
// Checks that your machine is ready: npm run check-env
// No dependencies: Node built-ins only.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import net from 'node:net';

if (existsSync('.env')) process.loadEnvFile('.env');
const env = (key, fallback) => process.env[key] ?? fallback;

const results = [];
const ok = (label, detail = '') => results.push({ status: 'ok', label, detail });
const warn = (label, detail) => results.push({ status: 'warn', label, detail });
const fail = (label, detail) => results.push({ status: 'fail', label, detail });

function run(cmd, args) {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** Opens a TCP socket, writes `request`, resolves with the bytes received until `isDone` says so. */
function tcpExchange(host, port, request, isDone, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    let data = Buffer.alloc(0);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`no answer within ${timeoutMs / 1000} s`));
    }, timeoutMs);
    socket.on('connect', () => socket.write(request));
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      const result = isDone(data, socket);
      if (result !== undefined) {
        clearTimeout(timer);
        socket.destroy();
        resolve(result);
      }
    });
    socket.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// --- MQTT 3.1.1 packets, just enough to check the broker -----------------------
const mqttString = (s) => {
  const b = Buffer.from(s, 'utf8');
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
};
const remainingLength = (n) => {
  const bytes = [];
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 0x80;
    bytes.push(byte);
  } while (n > 0);
  return Buffer.from(bytes);
};
const packet = (type, body) => Buffer.concat([Buffer.from([type]), remainingLength(body.length), body]);

function* readPackets(buffer) {
  let offset = 0;
  while (offset < buffer.length) {
    const type = buffer[offset] >> 4;
    let multiplier = 1;
    let length = 0;
    let i = offset + 1;
    let byte;
    do {
      if (i >= buffer.length) return;
      byte = buffer[i++];
      length += (byte & 0x7f) * multiplier;
      multiplier *= 128;
    } while (byte & 0x80);
    if (i + length > buffer.length) return;
    yield { type, body: buffer.subarray(i, i + length) };
    offset = i + length;
  }
}

async function checkMqtt(host, port) {
  const connect = packet(
    0x10,
    Buffer.concat([
      mqttString('MQTT'),
      Buffer.from([0x04, 0x02, 0x00, 0x1e]), // protocol 3.1.1, clean session, keepalive 30 s
      mqttString(`check-env-${process.pid}`),
    ]),
  );
  const subscribe = packet(0x82, Buffer.concat([Buffer.from([0x00, 0x01]), mqttString('monitors/+/vitals'), Buffer.from([0x00])]));

  return tcpExchange(
    host,
    port,
    connect,
    (data, socket) => {
      for (const { type, body } of readPackets(data)) {
        if (type === 2) {
          if (body[1] !== 0) return { error: `connection refused by the broker (code ${body[1]})` };
          if (!socket.subscribed) {
            socket.subscribed = true;
            socket.write(subscribe);
          }
        }
        if (type === 3) {
          const topicLength = body.readUInt16BE(0);
          const topic = body.subarray(2, 2 + topicLength).toString('utf8');
          const payload = JSON.parse(body.subarray(2 + topicLength).toString('utf8'));
          return { topic, payload };
        }
      }
      return undefined;
    },
    5000,
  );
}

// --- Checks ---------------------------------------------------------------------
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor >= 24) ok('Node.js', process.versions.node);
else fail('Node.js', `${process.versions.node} installed, 24 or later required`);

const npmVersion = run('npm', ['--version']);
if (!npmVersion) fail('npm', 'not found');
else if (Number(npmVersion.split('.')[0]) >= 11) ok('npm', npmVersion);
else warn('npm', `${npmVersion}: use npm 11 or later (npm install -g npm@11), or "npm ci"`);

const dockerVersion = run('docker', ['--version']);
if (!dockerVersion) fail('Docker', 'not found: install Docker Desktop (or Docker Engine)');
else if (!run('docker', ['compose', 'version'])) fail('Docker Compose', 'the "docker compose" command is missing');
else ok('Docker', dockerVersion.replace('Docker version ', ''));

if (existsSync('.env')) ok('.env', 'found');
else warn('.env', 'missing: cp .env.example .env (the defaults still work)');

const dbHost = env('DB_HOST', 'localhost');
const dbPort = Number(env('DB_PORT', '5432'));
try {
  // SSLRequest: any PostgreSQL server answers with a single byte, "S" or "N".
  const sslRequest = Buffer.from([0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f]);
  const answer = await tcpExchange(dbHost, dbPort, sslRequest, (data) => (data.length >= 1 ? data.toString('latin1', 0, 1) : undefined));
  if (answer === 'S' || answer === 'N') ok('PostgreSQL', `${dbHost}:${dbPort}`);
  else fail('PostgreSQL', `${dbHost}:${dbPort} answers, but it is not PostgreSQL`);
} catch (err) {
  fail('PostgreSQL', `${dbHost}:${dbPort} unreachable (${err.code ?? err.message}): docker compose up -d`);
}

const mqttUrl = new URL(env('MQTT_URL', 'mqtt://localhost:1883'));
const mqttHost = mqttUrl.hostname;
const mqttPort = Number(mqttUrl.port || 1883);
try {
  const result = await checkMqtt(mqttHost, mqttPort);
  if (result.error) {
    fail('MQTT broker', result.error);
  } else {
    ok('MQTT broker', `${mqttHost}:${mqttPort}`);
    const { deviceId, sequence, spo2, temperature } = result.payload;
    ok('Vitals data', `${result.topic}: ${deviceId} #${sequence}, SpO2 ${spo2?.value ?? '-'} %, temperature ${temperature?.value ?? '-'} °C`);
  }
} catch (err) {
  fail('MQTT broker', `${mqttHost}:${mqttPort} (${err.code ?? err.message}): docker compose up -d`);
}

const simulatorUrl = env('SIMULATOR_HTTP_URL', 'http://localhost:8080');
try {
  const res = await fetch(`${simulatorUrl}/health`, { signal: AbortSignal.timeout(3000) });
  if (res.ok) ok('Simulator HTTP', `${simulatorUrl}/health`);
  else fail('Simulator HTTP', `${simulatorUrl}/health answered ${res.status}`);
} catch (err) {
  fail('Simulator HTTP', `${simulatorUrl}/health unreachable (${err.cause?.code ?? err.name})`);
}

const apiUrl = `http://localhost:${env('API_PORT', '3000')}/api/health`;
try {
  const res = await fetch(apiUrl, { signal: AbortSignal.timeout(2000) });
  if (res.ok) ok('API (optional)', apiUrl);
  else warn('API (optional)', `${apiUrl} answered ${res.status}`);
} catch {
  warn('API (optional)', `not started (normal before "npm run dev")`);
}

// --- Report ---------------------------------------------------------------------
const icon = { ok: '✔', warn: '!', fail: '✖' };
const width = Math.max(...results.map((r) => r.label.length));
console.log('\nEnvironment check\n');
for (const r of results) console.log(`  ${icon[r.status]} ${r.label.padEnd(width)}  ${r.detail}`);
const failures = results.filter((r) => r.status === 'fail').length;
console.log(failures === 0 ? '\nAll set.\n' : `\n${failures} problem(s) to fix before you start.\n`);
process.exit(failures === 0 ? 0 : 1);
