import { Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Channel } from './channels/entities/channel.entity';
import { configRootModule } from './config/config-root';
import databaseConfig from './config/database.config';
import queueConfig from './config/queue.config';
import storageConfig from './config/storage.config';
import { typeOrmRootModule } from './database/typeorm-root';
import { AbandonedUploadSweeper } from './media/abandoned-upload.sweeper';
import { MediaModule } from './media/media.module';
import { VideoProcessor } from './media/video.processor';
import { QueueModule } from './queue/queue.module';
import { StorageModule } from './storage/storage.module';
import { User } from './users/entities/user.entity';
import { Video } from './videos/entities/video.entity';

// Second process of the application (phase-03-videos/TD-03): same code, no HTTP server,
// controllers or guards — only what video processing needs.
@Module({
  imports: [
    configRootModule([databaseConfig, storageConfig, queueConfig]),
    // The worker only queries videos, but TypeORM needs the whole relation
    // graph (Video -> Channel -> User) in its metadata.
    typeOrmRootModule([Channel, User]),
    TypeOrmModule.forFeature([Video]),
    StorageModule,
    QueueModule,
    MediaModule,
  ],
  providers: [VideoProcessor, AbandonedUploadSweeper],
})
export class WorkerModule implements OnApplicationShutdown {
  // Runs after every onModuleDestroy hook (queues, S3 clients, database pool).
  onApplicationShutdown(signal?: string): void {
    Logger.log(`Video worker stopped (${signal ?? 'no signal'})`, 'Worker');
  }
}
