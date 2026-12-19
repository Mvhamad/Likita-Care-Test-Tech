# Vital signs monitoring – delivery notes

A monitoring station for a labour ward. The simulator publishes SpO2 and temperature readings and alarms over MQTT. The NestJS API stores them in PostgreSQL and streams them live to the Angular interface. That interface has three screens:

| Screen | Route | What it does |
|---|---|---|
| Vue d'ensemble | `/` | One card per bed, sorted by severity, with live values, sparklines, a list of active alarms and key figures |
| Détail patient | `/patients/:deviceId` | Charts (1 min / 15 min / 1 h) with threshold lines and alarm markers, min/max/average and time outside thresholds, alarm banner with acknowledgement, threshold editing, start/stop, event log, alarm timeline |
| Alarmes et seuils | `/alarmes` | Paged alarm history with filters and CSV export, plus thresholds and sending settings for each monitor (one monitor or all at once) |

An audible alarm plays on every screen, and a header control shows the sound state.

## How to run

Prerequisites: Node.js 24+, Docker.

```bash
cp .env.example .env
docker compose up -d      # PostgreSQL + simulator (MQTT broker on 1883, HTTP on 8080)
npm install
npm run check-env         # checks that the database, broker and simulator answer
npm run dev               # API on http://localhost:3000, web on http://localhost:4200
```

Open http://localhost:4200 and click **« Activer le son »** in the header. Browsers block audio until the user interacts with the page.

The tables are created on startup (TypeORM `synchronize`), so there is no migration step.

**Port conflicts:**
- **WebSocket port 9001:** Windows sometimes reserves 9001, and then `docker compose up` fails on the simulator. Set `MQTT_WS_PORT=9002` in `.env`.
- **Local PostgreSQL on 5432:** if a PostgreSQL is already installed on the machine, set `DB_PORT=5433` in `.env`. Docker publishes the container on that port, and the API connects to the same one.

**Tests:**

```bash
npm test                  # API (Vitest) then web (Vitest through ng test)
npm run lint              # API (oxlint, type-aware)
```

**Triggering alarms by hand.** The simulator listens on `monitors/{id}/commands`, or `monitors/all/commands` for every monitor. `mosquitto_pub` runs from the official image, so nothing has to be installed:

```bash
docker run --rm --network likitacare-open_default eclipse-mosquitto \
  mosquitto_pub -h simulator -t monitors/MON-003/commands \
  -m '{"command":"set-scenario","scenario":"sensor-disconnected"}'
```

The network is named after the project folder. Check the name with `docker network ls`. The same commands can be sent from the UI: thresholds, start/stop, sent parameters.

## Architecture

```mermaid
flowchart LR
  subgraph Docker
    SIM["Monitor simulator<br/>MQTT broker :1883<br/>HTTP :8080"]
    DB[(PostgreSQL)]
  end

  subgraph API["NestJS API :3000"]
    MS["MonitoringService<br/>MQTT client, buffers,<br/>live state, commands"]
    HS["HistoryService<br/>read-only SQL"]
    CTRL["MonitoringController<br/>REST + SSE"]
  end

  subgraph WEB["Angular app :4200"]
    STORE["MonitoringStore<br/>signals"]
    SOUND["AlarmSound"]
    PAGES["Pages<br/>overview, patient, alarms"]
  end

  SIM -- "vitals 5 msg/s per monitor<br/>alerts (QoS 1)" --> MS
  MS -- "commands (QoS 1)" --> SIM
  MS -- "GET /monitors every 30 s<br/>and after each command" --> SIM
  MS -- "batched inserts every 1 s" --> DB
  HS --> DB
  CTRL --> MS
  CTRL --> HS
  CTRL -- "GET /api/stream (SSE)<br/>REST /api/*" --> STORE
  STORE --> PAGES
  STORE --> SOUND
```

The browser never talks to MQTT. The API is the only MQTT client. It validates and stores every message, then pushes to the browsers through server-sent events. SSE is plain HTTP, reconnects by itself, and needs no extra library. The Angular dev server proxies `/api` to port 3000.

### API (`apps/api/src/monitoring`)

| File | Role |
|---|---|
| `monitoring.service.ts` | MQTT subscription, message validation, duplicate filtering, vitals buffer, alarm storage, sync with the simulator state, commands and their confirmation, acknowledgement, overview |
| `history.service.ts` | Read-only queries: chart points and statistics, alarm history with filters and paging, CSV export |
| `monitoring.controller.ts` | HTTP routes (below) |
| `entities.ts` | TypeORM entities |
| `requests.dto.ts`, `command.dto.ts` | Input validation (class-validator) |

| Route | Purpose |
|---|---|
| `GET /api/overview` | State of every monitor: patient, settings, last values, 60 s of history, active alarms, unconfirmed command |
| `GET /api/stream` | SSE: `vitals` for each reading, `changed` when alarms, settings or commands change |
| `GET /api/monitors/:id/history?minutes=1\|15\|60` | Chart points (bucketed with `date_bin`), stats, alarms and commands of the last hour, gaps in the sequence |
| `POST /api/monitors/:id/commands` | Sends a simulator command (202). Returns 404 for an unknown monitor and 503 if the broker is down |
| `GET /api/alerts` | Alarm history: filter (all / active / critical / technical), monitor, start date, page |
| `GET /api/alerts/export` | The same list as CSV (`;`, UTF-8 BOM, French headers, decimal commas, opens directly in Excel) |
| `POST /api/alerts/:id/acknowledge` | `{ by, reason }`: 204, or 409 if already acknowledged |
| `GET /api/health` | Health check |

**Data model:**
- `patient`: from the messages, plus optional admission details.
- `monitor`: patient, scenario, running, sent parameters, thresholds as `jsonb`, last sync.
- `vital_reading`: one row per message, indexed on `(deviceId, timestamp)`.
- `alert`: the simulator's `alertId` is the primary key. Holds raised, cleared and acknowledgement details.
- `command_log`: target, payload, sent and confirmed times.

Unexpected errors go through `AllExceptionsFilter`. The client gets a generic message and a `correlationId`, and the details stay in the logs.

### Web (`apps/web/src/app`)

| Folder | Content |
|---|---|
| `core/monitoring.store.ts` | Single source of live state, as signals. Loads `/api/overview` and applies SSE events. Reloads are merged so a burst of events triggers one request |
| `core/alarm-sound.ts` | Audible alarm logic (below) |
| `core/view.ts` | Status ranking, French number/time formatting, threshold parsing |
| `core/history.ts` | API DTOs and their mapping |
| `pages/overview`, `pages/patient`, `pages/alarms` | The three screens, loaded lazily |
| `shared/` | Acknowledgement dialog, sound control, sparkline |

The app is built with standalone components, signals, `input()`/`model()`/`output()`, the `@if`/`@for` control flow, OnPush and zoneless change detection. The charts are hand-written SVG, with no chart library.

### Key behaviours

**Duplicate messages.**
- QoS 1 can deliver a message twice.
- A reading is dropped if neither its sequence nor its timestamp is newer than the last stored reading of that monitor.
- A simulator restart resets the sequence but has a newer timestamp, so its readings are kept.
- Alarms use the simulator's `alertId` as primary key, with `INSERT … ON CONFLICT DO NOTHING`.
- Covered by the test *"stores a message received twice only once"*.

**Missed messages.** Every 30 s, and after each command, the API reads `GET /monitors` and reconciles:
- It saves the running state, sent parameters and thresholds.
- It clears alarms the simulator no longer has.
- It creates alarms the API missed while it was down.
- A `cleared` message whose `raised` was missed is still stored.

**Gaps in the sequence numbers** are counted as lost messages and shown on the cards. They also mark the period when a sensor was disconnected.

**Commands.**
- Commands are published with QoS 1 and logged.
- The API then polls the simulator state every 50 ms, for up to 3 s, until the change is applied.
- Until then the row shows « En attente… ».

**Audible alarm.**
- A critical alarm loops `alarm-critical.wav`. A technical alarm loops the different `alarm-technical.wav`.
- One sound at a time, critical first.
- It plays while the alarm is active and not acknowledged, and stops when the alarm is cleared.
- « Couper le son 2 min » pauses it. A new alarm brings it back immediately. When the 2 minutes are over, it comes back if the alarm is still active.
- The header always shows the state: inactive (with « Activer le son »), active, ringing, or muted with the time left.
- If the browser blocks playback, the state switches back to inactive.

## Choices and trade-offs

| Choice | Why | Cost |
|---|---|---|
| API as the only MQTT client, SSE to the browser | One place validates, de-duplicates and stores. Same data on every screen. No broker credentials in the browser | One more hop of latency (a few ms). Every open page gets every reading |
| Store every reading, batched every second | Full history for charts and audits. A single insert of about 25 rows per second | Readings stay in memory for up to 1 s. If PostgreSQL is down, the buffer keeps about 5 min, then drops the oldest readings |
| Charts bucketed in SQL (`date_bin`, at most ~600 points) | The 1 h chart transfers about 600 points instead of 18 000 | Short spikes are averaged out (min/max are computed separately) |
| Reconcile with `GET /monitors` every 30 s | Recovers from missed MQTT messages and API restarts | An alarm can stay "active" up to 30 s too long if its `cleared` message is lost |
| Confirm commands by reading the simulator state | The simulator sends no acknowledgement. The UI only shows a change once it is applied | Polling for up to 3 s per command |
| TypeORM `synchronize: true` | Fast to iterate on an exercise | Not safe in production: the schema should be managed by migrations |
| Name typed in the acknowledgement dialog (kept in `localStorage`) | There is no authentication in the starter | Anyone can type any name |
| Bed number = monitor number | The simulator has no bed information | Wrong as soon as a monitor moves to another bed |
| Hand-written SVG charts | Small bundle, full control over threshold zones and alarm markers | More code to maintain than a chart library |

Deliberate shortcuts are marked in the code with `ponytail:` comments, each stating its limit and how to lift it.

## What I would do next

1. **Authentication and roles.** Know who acknowledges an alarm and who changes a threshold, instead of a typed name, and restrict commands to authorised staff.
2. **Migrations instead of `synchronize`.** Add a retention policy for `vital_reading`: partitioning by day or a TimescaleDB hypertable, then downsampling old data.
3. **Escalation.** Repeat or escalate an unacknowledged critical alarm after N minutes, for example to a pager or the head midwife.
4. **Resilience.**
   - A persistent MQTT session (`clean: false`) so the broker keeps messages while the API restarts.
   - A durable queue instead of the in-memory buffer.
   - A visible warning when the database is unreachable.
5. **Tests.**
   - End-to-end tests against the real simulator: alarm raised, then sound, then acknowledgement, then cleared.
   - Component tests for the threshold editor.
   - An ESLint config for the web app.
6. **Scaling the stream.** Send each browser only the monitors it displays, and throttle vitals to 1–2 updates per second on the overview.
7. **Accessibility and ward use.** A full-screen kiosk mode, larger touch targets, and a check of colour contrast and screen-reader labels on every alarm state.
