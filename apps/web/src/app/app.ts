import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { MonitoringStore } from './core/monitoring.store';
import { SoundControl } from './shared/sound-control';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, SoundControl],
  templateUrl: './app.html',
  styleUrl: './app.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {
  protected readonly store = inject(MonitoringStore);

  /** "mar. 8 déc. · 14:32:07" */
  protected readonly clock = computed(() => {
    const now = new Date(this.store.now());
    const day = now.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    return `${day} · ${now.toLocaleTimeString('fr-FR')}`;
  });
}
