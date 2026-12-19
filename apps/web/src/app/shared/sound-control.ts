import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { AlarmSound } from '../core/alarm-sound';
import { formatDuration } from '../core/view';

/** Always-visible sound state in the header: inactive, active, ringing or muted (with time left). */
@Component({
  selector: 'app-sound-control',
  template: `
    <div class="sound" [attr.data-state]="state()" role="status" aria-live="polite">
      @switch (state()) {
        @case ('off') {
          <span>🔇 Son inactif</span>
          <button type="button" (click)="sound.enable()">Activer le son</button>
        }
        @case ('muted') {
          <span>🔕 Son coupé · {{ left() }}</span>
          <button type="button" (click)="sound.unmute()">Réactiver</button>
        }
        @case ('ringing') {
          <span>🔊 Alarme {{ sound.kind() === 'critical' ? 'critique' : 'technique' }}</span>
          <button type="button" (click)="sound.mute()">Couper le son 2 min</button>
        }
        @default {
          <span>🔊 Son actif</span>
        }
      }
    </div>
  `,
  styles: `
    .sound { display: inline-flex; gap: 10px; align-items: center; padding: 4px 6px 4px 14px; font-size: 15px; border-radius: 999px; background: rgba(255, 255, 255, 0.1); }
    .sound[data-state='active'] { padding-right: 14px; }
    .sound[data-state='off'] { background: var(--color-technical); color: #1b1200; font-weight: 600; }
    .sound[data-state='ringing'] { background: var(--color-alarm); font-weight: 600; }
    .sound[data-state='muted'] { background: rgba(255, 255, 255, 0.2); font-variant-numeric: tabular-nums; }
    button { padding: 4px 12px; font: inherit; font-weight: 600; color: var(--color-navy); background: #fff; border: 0; border-radius: 999px; cursor: pointer; }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SoundControl {
  protected readonly sound = inject(AlarmSound);

  protected readonly state = computed(() => {
    if (!this.sound.enabled()) return 'off';
    if (this.sound.muteLeftMs() > 0) return 'muted';
    return this.sound.kind() ? 'ringing' : 'active';
  });
  protected readonly left = computed(() => formatDuration(this.sound.muteLeftMs()));
}
