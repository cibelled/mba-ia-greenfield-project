import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '@nestjs/config';
import { getQueueToken } from '@nestjs/bullmq';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import queueConfig from '../config/queue.config';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
  type ProcessVideoJobData,
} from './queue.constants';
import { QueueModule } from './queue.module';
import { VideoProcessingProducer } from './video-processing.producer';

describe('VideoProcessingProducer (integration)', () => {
  let module: TestingModule;
  let producer: VideoProcessingProducer;
  let queue: Queue<ProcessVideoJobData>;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        QueueModule,
      ],
    }).compile();
    producer = module.get(VideoProcessingProducer);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  // Integration suites run --runInBand; emptying the queue around each test
  // keeps them isolated from each other and from other suites (phase-03-videos/TD-11).
  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  it('enqueues a process-video job whose id is the video id', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job).toBeDefined();
    expect(job!.name).toBe(PROCESS_VIDEO_JOB);
    expect(job!.data).toEqual({ videoId });
  });

  it('does not create a second job when the same video is enqueued twice', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);
    await producer.enqueue(videoId);

    expect(await queue.getJobCountByTypes('waiting')).toBe(1);
  });

  it('creates the job with 3 attempts and exponential backoff of 30000 ms', async () => {
    const videoId = randomUUID();

    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(job!.opts.attempts).toBe(3);
    expect(job!.opts.backoff).toEqual({ type: 'exponential', delay: 30000 });
  });

  it('lets the same video be enqueued again after its failed job is removed', async () => {
    const videoId = randomUUID();
    await producer.enqueue(videoId);

    const config = queueConfig();
    const worker = new Worker<ProcessVideoJobData>(
      VIDEO_PROCESSING_QUEUE,
      () => {
        throw new UnrecoverableError('forced failure');
      },
      {
        connection: { host: config.host, port: config.port },
        prefix: config.prefix,
      },
    );
    await once(worker, 'failed');
    await worker.close();
    expect(await (await queue.getJob(videoId))!.isFailed()).toBe(true);

    await producer.removeFailedJob(videoId);
    await producer.enqueue(videoId);

    const job = await queue.getJob(videoId);
    expect(await job!.isWaiting()).toBe(true);
  });

  it('keeps a job that has not failed when removeFailedJob is called', async () => {
    const videoId = randomUUID();
    await producer.enqueue(videoId);

    await producer.removeFailedJob(videoId);

    expect(await queue.getJob(videoId)).toBeDefined();
  });
});
