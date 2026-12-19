import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { MonitoringStore, type ActiveAlert } from './monitoring.store';

export type SoundKind = 'critical' | 'technical';

export const MUTE_MS = 2 * 60_000;

const FILES: Record<SoundKind, string> = {
  critical: '/sounds/alarm-critical.wav',
  technical: '/sounds/alarm-technical.wav',
};

/** The one sound to play: critical before technical, only for alarms nobody acknowledged yet. */
export function soundFor(alerts: readonly Pick<ActiveAlert, 'type' | 'severity' | 'acknowledged'>[]): SoundKind | null {
  const ringing = alerts.filter((a) => !a.acknowledged);
  if (ringing.some((a) => a.type === 'threshold' && a.severity === 'critical')) return 'critical';
  if (ringing.some((a) => a.type === 'technical')) return 'technical';
  return null;
}

/**
 * Plays the alarm sound in a loop while an alarm is active and not acknowledged.
 * "Couper le son 2 min" pauses it; a new alarm, or the end of the 2 minutes, brings it back.
 */
@Injectable({ providedIn: 'root' })
export class AlarmSound {
  private readonly store = inject(MonitoringStore);

  /** Browsers block sound until the user interacts with the page: false until "Activer le son". */
  readonly enabled = signal(false);
  readonly mutedUntil = signal<number | null>(null);
  readonly kind = computed(() => soundFor(this.store.alerts()));
  readonly muteLeftMs = computed(() => Math.max(0, (this.mutedUntil() ?? 0) - this.store.now()));
  readonly playing = computed(() => this.enabled() && this.kind() !== null && this.muteLeftMs() === 0);

  private readonly audio = new Map<SoundKind, HTMLAudioElement>();
  private ringingIds = new Set<string>();

  constructor() {
    // A new alarm brings the sound back at once, even while muted.
    effect(() => {
      const ids = this.store.alerts().filter((a) => !a.acknowledged).map((a) => a.id);
      if (ids.some((id) => !this.ringingIds.has(id))) this.mutedUntil.set(null);
      this.ringingIds = new Set(ids);
    });
    effect(() => {
      const want = this.playing() ? this.kind() : null;
      for (const kind of ['critical', 'technical'] as const) {
        const audio = this.audio.get(kind);
        if (kind === want) this.play(kind);
        else if (audio && !audio.paused) {
          audio.pause();
          audio.currentTime = 0;
        }
      }
    });
  }

  // ponytail: relies on the page's sticky user activation (Chrome, Edge, Firefox); Safari may need play() inside the click.
  enable(): void {
    this.enabled.set(true);
  }

  mute(): void {
    this.mutedUntil.set(this.store.now() + MUTE_MS);
  }

  unmute(): void {
    this.mutedUntil.set(null);
  }

  private play(kind: SoundKind): void {
    let audio = this.audio.get(kind);
    if (!audio) {
      audio = new Audio(FILES[kind]);
      audio.loop = true;
      this.audio.set(kind, audio);
    }
    if (!audio.paused) return;
    // Blocked by the browser (or file missing): show the sound as inactive so someone turns it back on.
    audio.play().catch(() => this.enabled.set(false));
  }
}
