import type { ValidationError } from 'joi';
import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  STORAGE_ACCESS_KEY_ID: 'access-key',
  STORAGE_SECRET_ACCESS_KEY: 'secret-key',
  STORAGE_BUCKET: 'bucket',
  REDIS_HOST: 'redis',
};

// Joi types `value` as `any`; narrow it once for the specs below.
const validate = (
  env: Record<string, string>,
  omit: string[] = [],
): { error?: ValidationError; value: Record<string, unknown> } => {
  const merged: Record<string, string> = { ...requiredEnv, ...env };
  for (const key of omit) {
    delete merged[key];
  }
  const result = envValidationSchema.validate(merged, {
    allowUnknown: true,
    abortEarly: false,
  });
  return {
    error: result.error,
    value: result.value as Record<string, unknown>,
  };
};

describe('envValidationSchema — SWAGGER_ENABLED', () => {
  it('should reject SWAGGER_ENABLED with an invalid value', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'invalid' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('SWAGGER_ENABLED');
  });

  it('should accept SWAGGER_ENABLED=true', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'true' });
    expect(error).toBeUndefined();
  });

  it('should accept SWAGGER_ENABLED=false', () => {
    const { error } = validate({ SWAGGER_ENABLED: 'false' });
    expect(error).toBeUndefined();
  });

  it('should apply default false when SWAGGER_ENABLED is not set', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value.SWAGGER_ENABLED).toBe('false');
  });
});

describe('envValidationSchema — storage and queue', () => {
  it.each([
    'STORAGE_ACCESS_KEY_ID',
    'STORAGE_SECRET_ACCESS_KEY',
    'STORAGE_BUCKET',
    'REDIS_HOST',
  ])('should reject the environment when %s is missing', (key) => {
    const { error } = validate({}, [key]);
    expect(error).toBeDefined();
    expect(error!.message).toContain(key);
  });

  it('should apply storage, upload and queue defaults', () => {
    const { value, error } = validate({});
    expect(error).toBeUndefined();
    expect(value).toMatchObject({
      STORAGE_ENDPOINT: 'http://minio:9000',
      STORAGE_PUBLIC_ENDPOINT: 'http://localhost:9000',
      STORAGE_REGION: 'us-east-1',
      STORAGE_PRESIGN_TTL_SECONDS: 3600,
      UPLOAD_PART_SIZE_BYTES: 67108864,
      UPLOAD_TTL_HOURS: 24,
      REDIS_PORT: 6379,
      QUEUE_PREFIX: 'bull',
    });
  });

  it('should reject UPLOAD_PART_SIZE_BYTES below the 5 MiB S3 minimum', () => {
    const { error } = validate({ UPLOAD_PART_SIZE_BYTES: '1048576' });
    expect(error).toBeDefined();
    expect(error!.message).toContain('UPLOAD_PART_SIZE_BYTES');
  });
});
