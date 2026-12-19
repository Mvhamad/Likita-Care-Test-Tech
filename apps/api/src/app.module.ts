import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { HealthModule } from './health/health.module.js';
import { MonitoringModule } from './monitoring/monitoring.module.js';
import { TypeOrmModule } from '@nestjs/typeorm';
import { join } from 'path';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env', '../../.env'] }),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        // const host = config.get<string>('DB_HOST') || 'localhost';
        // const port = Number(config.get<string>('DB_PORT') || 5432);
        // const username = config.getOrThrow<string>('DB_USER');
        // const password = config.getOrThrow<string>('DB_PASSWORD');
        // const database = config.getOrThrow<string>('DB_NAME');
        // const syncSetting = (config.get<string>('DB_SYNC') || 'false').toLowerCase();
        
          type: 'postgres' as const,
          host : config.get<string>('DB_HOST'),
          port : config.get<number>('DB_PORT'),
          username: config.get<string>('DB_USER'),
          password : config.get<string>('DB_PASSWORD'),
          database: config.get<string>('DB_NAME'),
          autoLoadEntities: true,
          migrations: [join(import.meta.dirname, 'db/migrations/*.js')],
          migrationsRun: true,
          synchronize: true,
        
      }),
    }),
    HealthModule,
    MonitoringModule,
  ],
})
export class AppModule {}
