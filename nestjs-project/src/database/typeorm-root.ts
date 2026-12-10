import type { DynamicModule } from '@nestjs/common';
import { ConfigModule, type ConfigType } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import type { PostgresConnectionOptions } from 'typeorm/driver/postgres/PostgresConnectionOptions';
import databaseConfig from '../config/database.config';

// Shared by the API and the worker. Entities come from forFeature
// (autoLoadEntities); `entities` adds those a process only needs as relation
// targets.
export function typeOrmRootModule(
  entities: NonNullable<PostgresConnectionOptions['entities']> = [],
): DynamicModule {
  return TypeOrmModule.forRootAsync({
    imports: [ConfigModule],
    inject: [databaseConfig.KEY],
    useFactory: (dbConfig: ConfigType<typeof databaseConfig>) => ({
      type: 'postgres',
      host: dbConfig.host,
      port: dbConfig.port,
      username: dbConfig.username,
      password: dbConfig.password,
      database: dbConfig.name,
      entities,
      autoLoadEntities: true,
      synchronize: false,
    }),
  });
}
