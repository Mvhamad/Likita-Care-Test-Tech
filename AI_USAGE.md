# AI usage

## Tools

| Tool | Used for |
|---|---|
| **Claude Code** (VS Code extension, Claude Opus model) | Pair programming across the whole project: reading the brief, writing the API and the UI, tests, debugging and checks |

I chose an agent that works directly in the repository because the exercise covers many files: entities, MQTT handling, SQL, Angular pages and tests. The agent can read the starter, run the build and the tests, and check its own output, so I could review working changes instead of pasting snippets back and forth.

## What I used it for

- **Understanding the brief.** It read `README.md` and `docs/SIMULATEUR.md`: topics, message formats, commands, scenarios. Before writing any code it asked me which data to store. I chose alarms, monitors and patients, every reading, and the commands sent.
- **Environment debugging.** `docker compose up -d` failed on the simulator with *"ports are not available: 0.0.0.0:9001"*. The tool found that Windows reserves that port (`netsh` excluded port range) and made the host port configurable (`MQTT_WS_PORT`). It did not change any Windows settings.
- **Backend.**
  - TypeORM entities.
  - The MQTT ingestion service: validation, duplicate filtering, batched inserts.
  - The history and alarm queries.
  - Commands confirmed against the simulator state.
  - The SSE stream and the CSV export.
- **Frontend from the Figma mock-ups.** The Figma links could not be opened by the tool, so I shared screenshots of each screen. It built the three screens and connected them to the API. It took headless-browser screenshots of the running app to compare with the mock-ups, then fixed what differed:
  - decimal commas in French number formats
  - units wrapping onto a new line
  - the bed sort order
- **Requirements check.** I gave it the audible-alarm and testing requirements. It found what was missing:
  - The sound played only once instead of looping.
  - There was no mute and no visible sound state.
  - Error messages were not the required generic one.
  - A reading redelivered after a newer one would have been stored twice.

  It fixed each point and added the tests.
- **Documentation.** First drafts of `README_2.md` and this file, which I reviewed and edited.

Throughout, I reviewed the diffs and ran the app myself with `npm run dev`. I made the product decisions: what to store, the screens, the acknowledgement flow.

## Where I corrected the tool

**1. Data from the monitor state was not saved.**
The first version of the API only stored what arrived over MQTT: readings and alarms. I asked for the data the monitor reports about itself to be saved as well. The tool then added a sync with the simulator's `GET /monitors` every 30 s and after each command. It saves:
- the running state, sent parameters and thresholds
- reconciled alarms: those cleared while the API was not listening, and those it missed

This also made the API recover correctly after a restart, which the first version did not.

**2. Testing against my real database.**
The tool tested the acknowledgement endpoint against my local PostgreSQL. It left an acknowledgement by "Test Claude" on a real alarm and sent a few threshold commands. Later, the « Acquitter » button was missing on bed 2, and I reported it. The cause was that test acknowledgement: the button is hidden once an alarm is acknowledged. The tool removed only that row and confirmed the button was back.

Lesson: an AI agent that can run commands should test against a throw-away database or fixtures, not the developer's data. Since then I check what it writes before letting it run requests against my environment.
