import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { MONITORING_ENTITIES } from './entities.js';
import { MonitoringController } from './monitoring.controller.js';
import { HistoryService } from './history.service.js';
import { MonitoringService } from './monitoring.service.js';

@Module({
  imports: [TypeOrmModule.forFeature(MONITORING_ENTITIES)],
  controllers: [MonitoringController],
  providers: [MonitoringService, HistoryService],
})
export class MonitoringModule {}
