import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getQueueToken } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { VIDEO_PROCESSING_QUEUE } from './queue/queue.constants';
import { WorkerModule } from './worker.module';

async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // SIGTERM from `docker compose stop` runs onModuleDestroy hooks, which close
  // the queues, the S3 clients and the database pool.
  app.enableShutdownHooks();

  const queue = app.get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE));
  await queue.waitUntilReady();
  Logger.log('Video worker started and connected to Redis', 'Worker');
}
void bootstrap();
