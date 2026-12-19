import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { History } from '../../core/history';
import { PARAMETER, describeCommand, formatClock, formatTime } from '../../core/view';

const HOUR_MS = 3_600_000;

/** Last hour at a glance: alarm durations and the moments commands were sent. */
@Component({
  selector: 'app-alarm-timeline',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel" aria-labelledby="timeline-title">
      <header>
        <h2 id="timeline-title">Frise des alarmes · dernière heure</h2>
        <span class="legend critical"><span class="dot"></span>Critique</span>
        <span class="legend technical"><span class="dot"></span>Technique</span>
        <span class="legend command"><span class="dot"></span>Commande</span>
      </header>
      <div class="bar">
        @for (s of items().segments; track $index) {
          <span class="segment" [class]="'segment ' + s.kind" [style.left.%]="s.left" [style.width.%]="s.width" [title]="s.title"></span>
        }
        @for (c of items().commands; track $index) {
          <span class="command-mark" [style.left.%]="c.left" [title]="c.title"></span>
        }
        <span class="now" aria-hidden="true"></span>
      </div>
      <div class="ticks" aria-hidden="true">
        @for (tick of items().ticks; track $index) {
          <span>{{ tick }}</span>
        }
      </div>
    </section>
  `,
  styles: `
    .panel { padding: 16px 24px 16px; background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 10px; box-shadow: var(--shadow-card); }
    header { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; }
    h2 { margin: 0 auto 0 0; font-size: 20px; }
    .legend { display: inline-flex; align-items: center; gap: 6px; padding: 4px 12px; border-radius: 999px; font-weight: 600; font-size: 15px; }
    .legend .dot { width: 8px; height: 8px; border-radius: 50%; background: currentColor; }
    .legend.critical { color: #fff; background: var(--color-alarm); }
    .legend.technical { color: var(--color-technical); background: var(--color-technical-soft); }
    .legend.command { color: var(--color-primary); background: var(--color-primary-soft); }
    .bar { position: relative; height: 18px; margin: 10px 0; background: var(--color-stopped-soft); border-radius: 999px; }
    .segment { position: absolute; top: 0; bottom: 0; min-width: 6px; border-radius: 3px; }
    .segment.critical { background: var(--color-alarm); }
    .segment.technical { background: var(--color-technical); }
    .command-mark { position: absolute; top: -12px; bottom: -12px; border-left: 2px dotted var(--color-primary); }
    .command-mark::before { content: ''; position: absolute; top: -3px; left: -4px; width: 6px; height: 6px; border-radius: 50%; background: var(--color-primary); }
    .now { position: absolute; right: 0; top: -12px; bottom: -12px; width: 2px; background: var(--color-navy); }
    .ticks { display: flex; justify-content: space-between; margin-top: 20px; color: var(--color-text-muted); font-size: 14px; }
  `,
})
export class AlarmTimeline {
  readonly history = input.required<History | null>();
  readonly now = input.required<number>();

  protected readonly items = computed(() => {
    const now = this.now();
    const from = now - HOUR_MS;
    const pct = (t: number) => ((Math.min(now, Math.max(from, t)) - from) / HOUR_MS) * 100;
    const h = this.history();
    const segments = (h?.alerts ?? [])
      .filter((a) => (a.clearedAt ?? now) >= from)
      .map((a) => {
        const end = a.clearedAt ?? now;
        const what = a.type === 'technical' ? `Capteur ${PARAMETER[a.parameter].label} débranché` : a.parameter === 'spo2' ? 'Alarme SpO2' : 'Alarme température';
        return {
          kind: a.severity === 'critical' ? 'critical' : 'technical',
          left: pct(a.start),
          width: pct(end) - pct(a.start),
          title: `${what} · ${formatClock(a.start)} → ${a.clearedAt ? formatClock(a.clearedAt) : 'en cours'}`,
        };
      });
    const commands = (h?.commands ?? [])
      .filter((c) => c.sentAt >= from)
      .map((c) => ({ left: pct(c.sentAt), title: `${formatClock(c.sentAt)} · ${describeCommand(c.payload)}` }));
    const ticks = [0, 1, 2, 3].map((i) => formatTime(from + (i * HOUR_MS) / 4)).concat('maintenant');
    return { segments, commands, ticks };
  });
}
