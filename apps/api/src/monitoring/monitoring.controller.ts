import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { CommandDto } from './command.dto.js';
import { MonitoringService } from './monitoring.service.js';

@Controller()
export class MonitoringController {
  constructor(private readonly monitoring: MonitoringService) {}

  /** One entry per monitor: patient, scenario, latest vitals and active alarms. */
  @Get('overview')
  overview() {
    return this.monitoring.overview();
  }

  /** Sends a command to one monitor, or to every monitor with deviceId "all". */
  @Post('monitors/:deviceId/commands')
  @HttpCode(202)
  async sendCommand(@Param('deviceId') deviceId: string, @Body() body: CommandDto): Promise<void> {
    await this.monitoring.sendCommand(deviceId, body.toCommand());
  }
}
