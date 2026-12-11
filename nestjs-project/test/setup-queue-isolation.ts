import { TEST_QUEUE_PREFIX } from '../src/queue/queue.constants';

// Runs after dotenv/config in every Jest config and overrides any .env value:
// test queues live under their own Redis prefix, so the Compose
// `video-worker` (default prefix) never consumes jobs created by the suites.
process.env.QUEUE_PREFIX = TEST_QUEUE_PREFIX;
