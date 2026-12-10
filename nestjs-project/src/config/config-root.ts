import { ConfigModule, type ConfigFactory } from '@nestjs/config';
import { envValidationSchema } from './env.validation';

// Shared by the API and the worker: both read the same .env, validated by the
// same schema, but each loads only the namespaces it uses.
export function configRootModule(
  load: ConfigFactory[],
): ReturnType<typeof ConfigModule.forRoot> {
  return ConfigModule.forRoot({
    isGlobal: true,
    load,
    validationSchema: envValidationSchema,
    validationOptions: { allowUnknown: true, abortEarly: false },
  });
}
