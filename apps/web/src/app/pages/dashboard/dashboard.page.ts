import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { catchError, map, of, startWith } from 'rxjs';
import { ApiHealthService } from '../../core/api-health.service';

type ApiState = 'loading' | 'online' | 'degraded' | 'offline';

@Component({
  selector: 'app-dashboard-page',
  templateUrl: './dashboard.page.html',
  styleUrl: './dashboard.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DashboardPage {
  private readonly health = inject(ApiHealthService);

  protected readonly apiState = toSignal(
    this.health.check().pipe(
      map((h): ApiState => (h.status === 'ok' ? 'online' : 'degraded')),
      catchError(() => of<ApiState>('offline')),
      startWith<ApiState>('loading'),
    ),
    { requireSync: true },
  );
}
