import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { History } from '../../core/history';
import { PARAMETER, describeCommand, formatClock, formatNumber, formatSpan, formatThreshold, formatValue } from '../../core/view';

type Kind = 'alarm' | 'technical' | 'command' | 'ack';

interface JournalEvent {
  at: number;
  kind: Kind;
  title: string;
  detail: string;
}

/** A command not confirmed after this long is shown as not confirmed. */
const CONFIRM_WAIT_MS = 4000;

/** Alarms, acknowledgements and commands of the period, newest first. */
@Component({
  selector: 'app-event-journal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="panel" aria-labelledby="journal-title">
      <header>
        <h2 id="journal-title">Journal des événements</h2>
        <span>{{ periodLabel() }}</span>
      </header>
      <ol>
        @for (e of events(); track $index) {
          <li>
            <time>{{ clock(e.at) }}</time>
            <span class="icon" [attr.data-kind]="e.kind" aria-hidden="true">
              @switch (e.kind) {
                @case ('alarm') { <svg viewBox="0 0 24 24"><path d="M12 3 2 21h20L12 3Zm0 6v6m0 3v.01" /></svg> }
                @case ('technical') { <svg viewBox="0 0 24 24"><path d="M9 2v5m6-5v5M6 7h12v4a6 6 0 0 1-12 0V7Zm6 10v5" /></svg> }
                @case ('command') { <svg viewBox="0 0 24 24"><path d="m3 11 18-8-8 18-2-8-8-2Z" /></svg> }
                @case ('ack') { <svg viewBox="0 0 24 24"><path d="m4 12 5 5L20 6" /></svg> }
              }
            </span>
            <span class="text">
              <strong>{{ e.title }}</strong>
              @if (e.detail) {
                <small>{{ e.detail }}</small>
              }
            </span>
          </li>
        } @empty {
          <li class="none">Aucun événement sur la période.</li>
        }
      </ol>
    </section>
  `,
  styles: `
    .panel { background: var(--color-surface); border: 1px solid var(--color-border); border-radius: 10px; box-shadow: var(--shadow-card); }
    header { display: flex; justify-content: space-between; align-items: center; padding: 16px 24px 12px; border-bottom: 1px solid var(--color-border); }
    h2 { margin: 0; font-size: 20px; }
    header span { color: var(--color-text-muted); font-size: 16px; }
    ol { list-style: none; margin: 0; padding: 0; max-height: 420px; overflow-y: auto; }
    li { display: grid; grid-template-columns: 64px 24px 1fr; gap: 10px; padding: 12px 24px; border-bottom: 1px solid var(--color-border); }
    li:last-child { border-bottom: 0; }
    time { color: var(--color-text-muted); font-size: 14px; font-variant-numeric: tabular-nums; }
    .icon svg { width: 22px; height: 22px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
    .icon[data-kind='alarm'] { color: var(--color-alarm); }
    .icon[data-kind='technical'] { color: var(--color-technical); }
    .icon[data-kind='command'] { color: var(--color-primary); }
    .icon[data-kind='ack'] { color: var(--color-stable); }
    strong { display: block; font-size: 16px; }
    small { color: var(--color-text-muted); font-size: 14px; }
    .none { display: block; color: var(--color-text-muted); }
  `,
})
export class EventJournal {
  readonly history = input.required<History | null>();
  /** Start of the period: older events are not shown. */
  readonly from = input.required<number>();
  readonly now = input.required<number>();
  readonly periodLabel = input('15 min');

  protected readonly clock = formatClock;

  protected readonly events = computed(() => {
    const h = this.history();
    if (!h) return [];
    const [from, now] = [this.from(), this.now()];
    const events: JournalEvent[] = [];

    for (const a of h.alerts) {
      const label = PARAMETER[a.parameter].label;
      const name = a.parameter === 'spo2' ? 'SpO2' : 'température';
      const ended = a.clearedAt !== null;
      if (a.start >= from) {
        if (a.type === 'technical') {
          events.push({
            at: a.start,
            kind: 'technical',
            title: `Capteur ${label} débranché${ended ? ` ${formatSpan(a.clearedAt! - a.start)}` : ''}`,
            detail: a.missing
              ? `Données manquantes : séquences ${formatNumber(a.missing.from)} → ${formatNumber(a.missing.to)}`
              : ended ? '' : 'En cours',
          });
        } else {
          const value = a.value === null ? '' : ` ${formatValue(a.parameter, a.value)} ${PARAMETER[a.parameter].unit}`;
          const limit = `${a.operator === 'gt' ? '>' : '<'} ${formatThreshold(a.parameter, a.threshold)}`;
          events.push({
            at: a.start,
            kind: 'alarm',
            title: `Alarme ${name}${value} (${limit})`,
            detail: ended
              ? `Durée ${formatSpan(a.clearedAt! - a.start)}`
              : `En cours · ${a.acknowledgedAt ? 'acquittée' : 'non acquittée'}${a.raisedAt ? '' : ' · début avant le démarrage du serveur'}`,
          });
        }
      }
      if (a.acknowledgedAt !== null && a.acknowledgedAt >= from) {
        events.push({
          at: a.acknowledgedAt,
          kind: 'ack',
          title: `${a.type === 'technical' ? 'Alerte capteur' : 'Alarme'} ${name} acquittée par ${a.acknowledgedBy}`,
          detail: a.acknowledgeReason ? `Motif : ${a.acknowledgeReason}` : '',
        });
      }
    }

    for (const c of h.commands) {
      if (c.sentAt < from) continue;
      events.push({
        at: c.sentAt,
        kind: 'command',
        title: `Commande envoyée : ${describeCommand(c.payload)}${c.target === 'all' ? ' (tous les moniteurs)' : ''}`,
        detail:
          c.confirmedAt !== null
            ? `Confirmée par le moniteur en ${Math.max(0, c.confirmedAt - c.sentAt)} ms`
            : now - c.sentAt < CONFIRM_WAIT_MS
              ? 'En attente de confirmation…'
              : 'Non confirmée par le moniteur',
      });
    }
    return events.sort((a, b) => b.at - a.at);
  });
}
