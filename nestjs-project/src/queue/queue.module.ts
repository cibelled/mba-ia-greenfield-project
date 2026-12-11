import { Module } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { BullModule } from '@nestjs/bullmq';
import queueConfig from '../config/queue.config';
import {
  VIDEO_MAINTENANCE_QUEUE,
  VIDEO_PROCESSING_QUEUE,
} from './queue.constants';
import { VideoProcessingProducer } from './video-processing.producer';

const registeredQueues = BullModule.registerQueue(
  { name: VIDEO_PROCESSING_QUEUE },
  { name: VIDEO_MAINTENANCE_QUEUE },
);

@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: (config: ConfigType<typeof queueConfig>) => ({
        connection: { host: config.host, port: config.port },
        // Shared config: queues, @Processor workers and job schedulers all
        // inherit the prefix, so every component sees the same namespace.
        prefix: config.prefix,
      }),
    }),
    registeredQueues,
  ],
  providers: [VideoProcessingProducer],
  // The queue registrations are re-exported so worker processors (SI-03.11+)
  // can consume the same queues.
  exports: [VideoProcessingProducer, registeredQueues],
})
export class QueueModule {}
