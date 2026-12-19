import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AlarmSound, MUTE_MS, soundFor } from './alarm-sound';
import { MonitoringStore, type ActiveAlert } from './monitoring.store';

const alert = (id: string, over: Partial<ActiveAlert> = {}): ActiveAlert => ({
  id,
  deviceId: 'MON-001',
  type: 'threshold',
  severity: 'critical',
  parameter: 'spo2',
  operator: 'lt',
  threshold: 90,
  since: 0,
  acknowledged: false,
  ...over,
});
const technical = (id: string) => alert(id, { type: 'technical', severity: 'warning', operator: null, threshold: null });

describe('soundFor', () => {
  it('plays the most urgent unacknowledged alarm', () => {
    expect(soundFor([])).toBeNull();
    expect(soundFor([technical('t')])).toBe('technical');
    expect(soundFor([technical('t'), alert('c')])).toBe('critical');
    expect(soundFor([technical('t'), alert('c', { acknowledged: true })])).toBe('technical');
  });
});

describe('AlarmSound', () => {
  // Records which file is playing.
  const playing = new Set<string>();
  class FakeAudio {
    loop = false;
    paused = true;
    currentTime = 0;
    constructor(readonly src: string) {}
    play() {
      this.paused = false;
      playing.add(this.src);
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
      playing.delete(this.src);
    }
  }

  function setup() {
    playing.clear();
    vi.stubGlobal('Audio', FakeAudio);
    const store = { alerts: signal<ActiveAlert[]>([]), now: signal(0) };
    TestBed.configureTestingModule({ providers: [{ provide: MonitoringStore, useValue: store }] });
    const sound = TestBed.inject(AlarmSound);
    const update = (fn: () => void) => (fn(), TestBed.tick());
    return { store, sound, update };
  }
  afterEach(() => vi.unstubAllGlobals());

  it('loops one sound, mutes for 2 minutes, and comes back for a new alarm or after the delay', () => {
    const { store, sound, update } = setup();
    update(() => store.alerts.set([alert('a')]));
    expect(playing.size).toBe(0); // not enabled yet: the browser would block it

    update(() => sound.enable());
    expect([...playing]).toEqual(['/sounds/alarm-critical.wav']);

    update(() => sound.mute());
    expect(playing.size).toBe(0);
    expect(sound.muteLeftMs()).toBe(MUTE_MS);

    update(() => store.alerts.set([alert('a'), technical('b')])); // new alarm: sound back at once
    expect([...playing]).toEqual(['/sounds/alarm-critical.wav']);

    update(() => sound.mute());
    update(() => store.now.set(MUTE_MS)); // the 2 minutes are over, alarm still active
    expect([...playing]).toEqual(['/sounds/alarm-critical.wav']);

    update(() => store.alerts.set([alert('a', { acknowledged: true }), technical('b')]));
    expect([...playing]).toEqual(['/sounds/alarm-technical.wav']);

    update(() => store.alerts.set([])); // cleared
    expect(playing.size).toBe(0);
  });
});
