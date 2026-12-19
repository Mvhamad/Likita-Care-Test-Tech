import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, Res, Sse } from '@nestjs/common';
import type { Response } from 'express';
import { CommandDto } from './command.dto.js';
import { HistoryService } from './history.service.js';
import { MonitoringService } from './monitoring.service.js';
import { AcknowledgeDto, AlertsQuery, HistoryQuery } from './requests.dto.js';

@Controller()
export class MonitoringController {
  constructor(
    private readonly monitoring: MonitoringService,
    private readonly history: HistoryService,
  ) {}

  /** One entry per monitor: patient, scenario, latest vitals and active alarms. */
  @Get('overview')
  overview() {
    return this.monitoring.overview();
  }

  /** Live stream (server-sent events): 'vitals' for each message, 'changed' to reload the overview. */
  @Sse('stream')
  stream() {
    return this.monitoring.events$;
  }

  /** Readings and statistics of the last 1, 15 or 60 minutes, plus the alarms and commands of the last hour. */
  @Get('monitors/:deviceId/history')
  monitorHistory(@Param('deviceId') deviceId: string, @Query() query: HistoryQuery) {
    return this.history.history(deviceId, query.minutes);
  }

  /** Sends a command to one monitor, or to every monitor with deviceId "all". */
  @Post('monitors/:deviceId/commands')
  @HttpCode(202)
  async sendCommand(@Param('deviceId') deviceId: string, @Body() body: CommandDto): Promise<void> {
    await this.monitoring.sendCommand(deviceId, body.toCommand());
  }

  /** Alarm history, newest first (active ones on top), with counts per filter. */
  @Get('alerts')
  alerts(@Query() query: AlertsQuery) {
    return this.history.alerts(query);
  }

  @Get('alerts/export')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportAlerts(@Query() query: AlertsQuery, @Res({ passthrough: true }) res: Response): Promise<string> {
    const day = new Date().toLocaleDateString('sv-SE');
    res.setHeader('Content-Disposition', `attachment; filename="alarmes-${day}.csv"`);
    return this.history.alertsCsv(query);
  }

  @Post('alerts/:id/acknowledge')
  @HttpCode(204)
  async acknowledge(@Param('id', ParseUUIDPipe) id: string, @Body() body: AcknowledgeDto): Promise<void> {
    await this.monitoring.acknowledge(id, body.by, body.reason ?? null);
  }
}
