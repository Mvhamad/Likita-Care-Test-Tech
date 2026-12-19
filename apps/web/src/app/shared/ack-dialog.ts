import { ChangeDetectionStrategy, Component, ElementRef, computed, inject, output, signal, viewChild } from '@angular/core';
import type { AlertRecord } from '../core/history';
import { MonitoringStore } from '../core/monitoring.store';
import { INCIDENT, PARAMETER, currentValue, formatClock, formatDuration, formatThreshold, formatValue } from '../core/view';

type AckTarget = Pick<AlertRecord, 'id' | 'type' | 'parameter' | 'operator' | 'threshold' | 'value' | 'start'> & {
  /** Monitor of the alarm: the dialog then shows its live value. */
  deviceId?: string;
  /** "Lit 2", or "Lit 2 · PAT-0002". */
  who?: string;
};

const NAME_KEY = 'likitacare.acknowledgedBy';
const OTHER = 'Autre';
const REASONS = [
  'Patiente examinée, situation prise en charge',
  'Capteur repositionné ou remplacé',
  'Fausse alarme (mouvement, capteur mal posé)',
  OTHER,
];

/** Asks why an alarm is acknowledged (and by whom), then saves it. Open it with open(). */
@Component({
  selector: 'app-ack-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <dialog #dialog (close)="target.set(null)" aria-labelledby="ack-title">
      @if (target(); as alert) {
        <form (submit)="submit($event)">
          <h2 id="ack-title">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20L12 3Zm0 6v6m0 3v.01" /></svg>
            {{ title() }}
          </h2>
          <dl class="facts">
            <div><dt>Valeur</dt><dd>{{ value() }}</dd></div>
            <div><dt>Seuil</dt><dd>{{ threshold(alert) }}</dd></div>
            <div><dt>Depuis</dt><dd>{{ since(alert) }}</dd></div>
            <div><dt>Déclenchée</dt><dd>{{ clock(alert.start) }}</dd></div>
          </dl>

          <fieldset>
            <legend>Motif (obligatoire)</legend>
            @for (r of reasons; track r) {
              <label class="choice" [class.checked]="motif() === r">
                <input type="radio" name="motif" required [value]="r" [checked]="motif() === r" (change)="motif.set(r)" />
                {{ r }}
              </label>
            }
          </fieldset>
          <textarea rows="3" [maxLength]="250" aria-label="Commentaire"
            [placeholder]="motif() === other ? 'Précisez le motif…' : 'Commentaire (facultatif)…'"
            [required]="motif() === other" [value]="comment()" (input)="comment.set($any($event.target).value)"></textarea>
          <label class="name">
            Votre nom
            <input type="text" required maxlength="40" autocomplete="name" [value]="by()" (input)="by.set($any($event.target).value)" />
          </label>

          <p class="note">{{ note(alert) }} Votre nom et l'heure sont enregistrés.</p>
          @if (error(); as message) {
            <p class="error" role="alert">{{ message }}</p>
          }
          <div class="actions">
            <button type="button" class="btn btn-outline" (click)="close()">Annuler</button>
            <button type="submit" class="btn btn-danger" [disabled]="busy() || !valid()">
              {{ busy() ? 'Enregistrement…' : "Acquitter l'alarme" }}
            </button>
          </div>
        </form>
      }
    </dialog>
  `,
  styles: `
    dialog { width: min(650px, 94vw); padding: 28px; color: var(--color-text); border: 0; border-radius: 16px; box-shadow: 0 16px 48px rgba(14, 31, 58, 0.35); }
    dialog::backdrop { background: rgba(14, 31, 58, 0.55); }
    h2 { display: flex; gap: 12px; align-items: center; margin: 0 0 16px; font-size: 21px; }
    h2 svg { width: 28px; height: 28px; fill: none; stroke: var(--color-alarm); stroke-width: 2; stroke-linejoin: round; stroke-linecap: round; }
    .facts { display: flex; gap: 32px; margin: 0 0 20px; padding: 12px 18px; background: var(--color-alarm-soft); border-radius: 8px; }
    .facts dt { font-size: 14px; color: var(--color-text-muted); }
    .facts dd { margin: 2px 0 0; font-size: 17px; font-weight: 700; font-variant-numeric: tabular-nums; }
    fieldset { display: grid; gap: 10px; margin: 0; padding: 0; border: 0; }
    legend { margin-bottom: 12px; font-weight: 600; }
    .choice { display: flex; gap: 14px; align-items: center; padding: 12px 16px; border: 1px solid var(--color-border); border-radius: 8px; cursor: pointer; }
    .choice.checked { background: var(--color-primary-soft); border: 2px solid var(--color-primary); padding: 11px 15px; }
    .choice input { width: 18px; height: 18px; margin: 0; accent-color: var(--color-primary); }
    textarea, .name input { padding: 12px 16px; font: inherit; border: 1px solid var(--color-border); border-radius: 8px; }
    textarea { width: 100%; margin-top: 12px; resize: vertical; box-sizing: border-box; }
    .name { display: flex; gap: 12px; align-items: center; margin-top: 12px; font-weight: 600; }
    .name input { flex: 1; padding: 8px 12px; font-weight: 400; }
    .note { margin: 14px 0 0; font-size: 14px; color: var(--color-text-muted); }
    .error { padding: 8px 12px; color: var(--color-alarm); background: var(--color-alarm-soft); border-radius: 6px; }
    .actions { display: flex; gap: 12px; justify-content: flex-end; margin-top: 20px; }
  `,
})
export class AckDialog {
  /** Emitted once the acknowledgement is saved. */
  readonly acknowledged = output<string>();

  private readonly store = inject(MonitoringStore);
  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');

  protected readonly reasons = REASONS;
  protected readonly other = OTHER;
  protected readonly target = signal<AckTarget | null>(null);
  protected readonly motif = signal<string | null>(null);
  protected readonly comment = signal('');
  protected readonly by = signal('');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly valid = computed(
    () => !!this.motif() && !!this.by().trim() && (this.motif() !== OTHER || !!this.comment().trim()),
  );

  protected readonly title = computed(() => {
    const a = this.target();
    if (!a) return '';
    const kind = a.type === 'technical' ? "l'alerte technique" : "l'alarme";
    return `Acquitter ${kind} ${PARAMETER[a.parameter].label}${a.who ? ` · ${a.who}` : ''}`;
  });

  /** Live value when the monitor is known, else the value that raised the alarm. */
  protected readonly value = computed(() => {
    const a = this.target();
    if (!a) return '';
    const monitor = a.deviceId ? this.store.monitors().find((m) => m.deviceId === a.deviceId) : undefined;
    const v = monitor ? currentValue(monitor, a.parameter) : a.value;
    if (v === null) return a.type === 'technical' ? 'Débranché' : '—';
    return `${formatValue(a.parameter, v)}\u00a0${PARAMETER[a.parameter].unit}`;
  });

  /** The name is the last one used on this computer, else the patient's midwife. */
  open(alert: AckTarget, defaultName: string | null = null): void {
    this.target.set(alert);
    this.motif.set(null);
    this.comment.set('');
    this.by.set(localStorage.getItem(NAME_KEY) ?? defaultName ?? '');
    this.error.set(null);
    this.dialog().nativeElement.showModal();
  }

  protected close(): void {
    this.dialog().nativeElement.close();
  }

  protected threshold(a: AckTarget): string {
    if (a.type === 'technical' || a.threshold === null) return '—';
    return `${a.operator === 'gt' ? '>' : '<'} ${formatThreshold(a.parameter, a.threshold)}`;
  }

  protected since(a: AckTarget): string {
    return formatDuration(this.store.now() - a.start);
  }

  protected clock(ms: number): string {
    return formatClock(ms);
  }

  protected note(a: AckTarget): string {
    const label = a.parameter === 'spo2' ? 'SpO2' : 'température';
    const until =
      a.type === 'technical'
        ? `le capteur ${label} est débranché`
        : `la ${label} est ${a.operator === 'gt' ? 'au-dessus du' : 'sous le'} seuil`;
    return `L'acquittement coupe le son, pas l'alarme : elle reste affichée tant que ${until}.`;
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const alert = this.target();
    const by = this.by().trim();
    if (!alert || !this.valid()) return;
    const comment = this.comment().trim();
    const reason = this.motif() === OTHER ? comment : [this.motif(), comment].filter(Boolean).join(' · ');
    this.busy.set(true);
    this.error.set(null);
    this.store.acknowledge(alert.id, by, reason).subscribe({
      next: () => {
        localStorage.setItem(NAME_KEY, by);
        this.busy.set(false);
        this.close();
        this.acknowledged.emit(alert.id);
      },
      error: () => {
        this.busy.set(false);
        this.error.set(INCIDENT);
      },
    });
  }
}
