import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsNotEmpty, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** Query of GET /api/monitors/:deviceId/history */
export class HistoryQuery {
  @Type(() => Number)
  @IsIn([1, 15, 60])
  minutes = 15;
}

/** Body of POST /api/alerts/:id/acknowledge */
export class AcknowledgeDto {
  /** Who acknowledges, e.g. "H. Issa". */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  by: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

export const ALERT_FILTERS = ['all', 'active', 'critical', 'technical'] as const;
export type AlertFilter = (typeof ALERT_FILTERS)[number];

/** Query of GET /api/alerts and GET /api/alerts/export */
export class AlertsQuery {
  /** Alarms that started from this time, plus every active one. Default: start of today. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @Matches(/^[A-Za-z0-9_-]{1,32}$/)
  deviceId?: string;

  @IsIn(ALERT_FILTERS)
  filter: AlertFilter = 'all';

  @Type(() => Number)
  @IsInt()
  @Min(1)
  page = 1;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize = 20;
}
