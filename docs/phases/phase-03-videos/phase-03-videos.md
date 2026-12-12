---
kind: phase
name: phase-03-videos
test_specs_aware: true
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-04T21:26:24.574-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-04T21:26:52.595-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-04T21:24:35.847-03:00"
  docs/decisions/technical-decisions-openapi-docs-nestjs.md: "2026-12-01T20:56:49.467-03:00"
  docs/decisions/technical-decisions-next-frontend-openapi-typing.md: "2026-12-01T20:56:49.464-03:00"
  docs/decisions/technical-decisions-next-frontend-config-base.md: "2026-12-01T20:56:49.460-03:00"
  docs/decisions/technical-decisions-next-frontend-msw-foundation.md: "2026-12-01T20:56:49.463-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver the video upload and processing pipeline: an S3-compatible storage service (MinIO in dev) and a background processing queue, resumable uploads of up to 10GB without impacting the API, automatic pre-registration of the video as a draft when the upload starts, automatic post-upload processing (duration and metadata extraction plus thumbnail generation from a video frame), a unique short URL per video, streaming playback without a full download, and video download by the user.

---

## Step Implementations

### SI-03.1 — Infra: MinIO, Redis, configuração e dependências

**Description:** Sobe os serviços de infraestrutura da fase (object storage MinIO e Redis) no Docker Compose e cria a configuração tipada e validada que todos os SIs seguintes consomem.

**Technical actions:**

1. Adicionar ao `nestjs-project/compose.yaml` o serviço `minio` com **tag de imagem fixada** (verificar que a tag ainda é baixável — upstream arquivado; fallback Quay/fork) e um serviço one-shot `minio-init` (`mc`) que cria o bucket único `streamtube-media` e aplica CORS para a origem do frontend: métodos `PUT`, `GET`, `HEAD`, header `Range` permitido e `ETag` exposto (per `phase-03-videos/TD-01`)
2. Adicionar o serviço `redis` com tag fixada e incluir `redis` e `minio` em `depends_on` do `nestjs-api` (per `phase-03-videos/TD-02`)
3. Criar `src/config/storage.config.ts` (`registerAs('storage')`: `endpoint`, `publicEndpoint`, `region`, `accessKeyId`, `secretAccessKey`, `bucket`, `forcePathStyle`, `presignTtlSeconds`, `partSizeBytes`, `uploadTtlHours`) e `src/config/queue.config.ts` (`registerAs('queue')`: `host`, `port`) seguindo o padrão namespaced herdado (per `phase-01-configuracao-base/TD-03`); endpoint interno usa o nome do serviço Compose (`http://minio:9000`), o público usa o host alcançável pelo navegador (per `phase-03-videos/TD-01`)
4. Declarar as novas chaves (`STORAGE_ENDPOINT`, `STORAGE_PUBLIC_ENDPOINT`, `STORAGE_REGION`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_BUCKET`, `STORAGE_PRESIGN_TTL_SECONDS`, `UPLOAD_PART_SIZE_BYTES`, `UPLOAD_TTL_HOURS`, `REDIS_HOST`, `REDIS_PORT`) no schema Joi `src/config/env.validation.ts` (per `phase-01-configuracao-base/TD-02`), no `.env.example` e nos `environment` do Compose; carregar os dois configs no `ConfigModule.forRoot`
5. Instalar `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `@nestjs/bullmq` e `bullmq` dentro do container, nas versões registradas em `library-refs.md`

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `envValidationSchema` | Integration: novas chaves obrigatórias rejeitadas quando ausentes; defaults aplicados | `src/config/env.validation.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `docker compose up -d` deixa `minio`, `redis`, `db` e `nestjs-api` em execução, e `minio-init` termina com sucesso
- O bucket `streamtube-media` existe após o `minio-init`
- Uma requisição `OPTIONS` de preflight vinda da origem do frontend ao MinIO recebe `Access-Control-Allow-Origin` e `Access-Control-Expose-Headers` contendo `ETag`
- A aplicação não inicia quando `STORAGE_BUCKET` ou `REDIS_HOST` estão ausentes do ambiente

---

### SI-03.2 — StorageModule (clientes S3 e operações de objeto)

**Description:** Encapsula todo acesso ao object storage num módulo próprio, com dois clientes S3 (interno e público) e as operações de multipart, presign e objeto que API, worker e sweeper usam.

**Technical actions:**

1. Criar `src/storage/storage.module.ts` com dois providers `S3Client` construídos a partir de `storageConfig` (`@Inject(storageConfig.KEY)`): `STORAGE_INTERNAL_CLIENT` (`endpoint` interno) e `STORAGE_PRESIGN_CLIENT` (`publicEndpoint`), ambos com `forcePathStyle: true`; o cliente de presign usa `requestChecksumCalculation: "WHEN_REQUIRED"` e `responseChecksumValidation: "WHEN_REQUIRED"` (per `phase-03-videos/TD-01`, `library-refs.md` → `@aws-sdk/client-s3`)
2. Criar `src/storage/storage.service.ts` com `createMultipartUpload`, `presignUploadPart`, `listParts`, `completeMultipartUpload` (ordena `Parts` por `PartNumber` ascendente), `abortMultipartUpload` (per `phase-03-videos/TD-04`, `phase-03-videos/TD-05`)
3. Acrescentar ao `StorageService` `headObject`, `putObject` (stream), `downloadToFile`, `deletePrefix` e `presignGet(key, { contentDisposition? })` com `getSignedUrl(client, command, { expiresIn })` (per `phase-03-videos/TD-09`, `library-refs.md` → `@aws-sdk/s3-request-presigner`)
4. Criar `src/storage/video-storage-keys.ts` com as chaves derivadas `videos/{id}/original`, `videos/{id}/processed.mp4`, `videos/{id}/thumbnail.jpg` (per `phase-03-videos/TD-01`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `StorageModule` | Unit: compilation test | `src/storage/storage.module.spec.ts` |
| `StorageService` | Integration: multipart round-trip contra MinIO real com prefixo de chave por suíte; URL pré-assinada usa o host público; GET pré-assinado responde `206` a `Range` (per `phase-03-videos/TD-11`) | `src/storage/storage.service.integration-spec.ts` |
| `videoStorageKeys` | Unit: formato das chaves | `src/storage/video-storage-keys.spec.ts` |

**Dependencies:** SI-03.1 — MinIO, bucket e `storageConfig` precisam existir

**Acceptance criteria:**

- Um upload multipart de 2 partes concluído pelo `StorageService` gera um objeto cujo `HeadObject` reporta o tamanho somado das partes
- URLs pré-assinadas de `UploadPart` e `GetObject` apontam para o `STORAGE_PUBLIC_ENDPOINT`, nunca para o host interno do Compose
- Um `PUT` feito com a URL pré-assinada de parte, sem cabeçalhos de checksum, é aceito pelo storage e devolve `ETag`
- `abortMultipartUpload` faz `ListParts` subsequente do mesmo `UploadId` falhar com upload inexistente

---

### SI-03.3 — Entidade Video, migration e gerador de public_id

**Description:** Cria a tabela `videos` com o ciclo de status de campo único e os campos de metadados/falha, mais o gerador do identificador curto usado nas URLs.

**Technical actions:**

1. Criar `src/videos/entities/video.entity.ts` com os campos, tipos e constraints de `### Data Model → Video` (enum `video_status_enum` com `draft`, `processing`, `ready`, `failed`, default `draft`) (per `phase-03-videos/TD-12`, `phase-03-videos/TD-06`)
2. Adicionar a relação `@ManyToOne(() => Channel)` em `Video` (`channel_id`) e `@OneToMany(() => Video)` em `src/channels/entities/channel.entity.ts`
3. Gerar a migration via `npm run migration:generate` (tabela, enum, unique em `public_id`, índices em `channel_id` e em (`status`, `created_at`)) e rodá-la com `migration:run` (per `.claude/rules/typeorm-migrations.md`)
4. Criar `src/videos/public-id.util.ts` — `generatePublicId()` com `crypto.randomBytes` codificado em base64url de 11 caracteres (per `phase-03-videos/TD-06`)
5. Criar `src/videos/videos.module.ts` com `TypeOrmModule.forFeature([Video])`, registrá-lo no `AppModule`, e incluir `Video` e a nova migration nos helpers de teste (`ALL_ENTITIES`, `cleanAllTables`, `migrations.integration-spec.ts` — tabela `videos` e enum `video_status_enum` em `MANAGED_TABLES`/`MANAGED_ENUM_TYPES`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `Video` | Integration: unique em `public_id`, default `status = draft`, FK para `channels`, colunas de metadados nulas por padrão | `src/videos/entities/video.entity.integration-spec.ts` |
| `generatePublicId` | Unit: 11 caracteres, alfabeto base64url, valores distintos em chamadas sucessivas | `src/videos/public-id.util.spec.ts` |
| migrations | Integration: aplica e reverte incluindo a nova migration | `src/database/migrations.integration-spec.ts` |
| `VideosModule` | Unit: compilation test | `src/videos/videos.module.spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- Inserir um vídeo sem `status` persiste `status = 'draft'`
- Inserir dois vídeos com o mesmo `public_id` falha por violação de unicidade
- Inserir um vídeo com `channel_id` inexistente falha por violação de FK
- `migration:run` seguido de `migration:revert` remove a tabela `videos` e o tipo `video_status_enum`

---

### SI-03.4 — QueueModule e produtor de processamento

**Description:** Configura a BullMQ sobre Redis e expõe o produtor que enfileira o processamento de um vídeo com deduplicação e política de retry.

**Technical actions:**

1. Criar `src/queue/queue.module.ts` com `BullModule.forRootAsync({ inject: [queueConfig.KEY], useFactory })` usando `connection: { host, port }` e `BullModule.registerQueue` para `video-processing` e `video-maintenance` (per `phase-03-videos/TD-02`, `library-refs.md` → `@nestjs/bullmq`)
2. Criar `src/queue/queue.constants.ts` com os nomes das filas e dos jobs (`video-processing`/`process-video`, `video-maintenance`/`sweep-abandoned-uploads`) e as opções padrão `attempts: 3`, `backoff: { type: 'exponential', delay: 30_000 }` (per `phase-03-videos/TD-12`)
3. Criar `src/queue/video-processing.producer.ts` — `enqueue(videoId)` via `@InjectQueue('video-processing')` com `jobId = videoId` e payload `{ videoId }` (per `phase-03-videos/TD-12`, `### Events/Messages → video-processing → process-video`)
4. Acrescentar `removeFailedJob(videoId)` ao produtor (usado pelo reprocesso para liberar o `jobId`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `QueueModule` | Unit: compilation test | `src/queue/queue.module.spec.ts` |
| `VideoProcessingProducer` | Integration: Redis real com fila isolada por suíte; `enqueue` duas vezes com o mesmo `videoId` gera um único job; job criado com `attempts` e `backoff` esperados (per `phase-03-videos/TD-11`) | `src/queue/video-processing.producer.integration-spec.ts` |

**Dependencies:** SI-03.1 — Redis e `queueConfig` precisam existir

**Acceptance criteria:**

- `enqueue(videoId)` cria um job em `video-processing` com `id = videoId` e payload `{ "videoId": "<uuid>" }`
- Uma segunda chamada `enqueue` com o mesmo `videoId`, enquanto o job existe, não cria um segundo job
- O job criado carrega `attempts = 3` e backoff exponencial com `delay = 30000`
- Após `removeFailedJob(videoId)`, um novo `enqueue(videoId)` cria um job novo

---

### SI-03.5 — VideosService: pré-cadastro e ciclo do upload

**Description:** Implementa a regra de negócio do upload — pré-cadastro como rascunho, presign e listagem de partes, conclusão com checagem de tamanho e transição para `processing` — e as exceções de domínio correspondentes.

**Technical actions:**

1. Adicionar a `src/common/exceptions/domain.exception.ts` as exceções `VideoNotFoundException` (`VIDEO_NOT_FOUND`, 404), `VideoNotInDraftException` (`VIDEO_NOT_IN_DRAFT`, 409), `FileTooLargeException` (`FILE_TOO_LARGE`, 413) e `UploadCompletionFailedException` (`UPLOAD_COMPLETION_FAILED`, 422) (per `### Error Catalog`, `phase-02-auth/TD-07`)
2. Criar `src/videos/videos.service.ts` com `initiate(userId, { filename, mime_type, size })`: resolve o canal do usuário, gera `public_id` com retry em violação de unicidade (SAVEPOINT por tentativa, per `.claude/rules/typeorm-queries.md`), chama `createMultipartUpload` na chave `videos/{id}/original` e persiste o rascunho com `upload_id`; retorna `part_size` e `part_count` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-06`)
3. Implementar `findOwnedByPublicId(userId, publicId)` (lança `VideoNotFoundException` para inexistente ou de outro canal), `presignParts` e `listParts`, ambos exigindo `status = draft` (per `phase-03-videos/TD-09` revision, `phase-03-videos/TD-04`)
4. Implementar `complete(userId, publicId, parts)`: `completeMultipartUpload` (rejeição do storage → `UploadCompletionFailedException`, vídeo permanece `draft`), `headObject` — acima de 10 GiB apaga o objeto, grava `status = failed` com `processing_error_code = FILE_TOO_LARGE` e lança `FileTooLargeException` (per `phase-03-videos/TD-08`)
5. No sucesso de `complete`, update condicional `draft → processing` com `upload_id = null` (`WHERE status = 'draft'`, zero linhas → `VideoNotInDraftException`) seguido de `VideoProcessingProducer.enqueue(video.id)` (per `phase-03-videos/TD-12`, `phase-03-videos/TD-05`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: ramos de posse, status ≠ draft, mapeamento de rejeição do storage, arquivo acima de 10 GiB, retry de `public_id` (storage, producer e repositório mockados) | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: DB + MinIO + Redis reais — `initiate` persiste rascunho com `upload_id`; `complete` move para `processing` e enfileira um único job; segundo `complete` falha com conflito | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.2 (StorageService), SI-03.3 (entidade Video), SI-03.4 (producer)

**Acceptance criteria:**

- `initiate` persiste um vídeo `draft` vinculado ao canal do usuário, com `upload_id` preenchido e `public_id` de 11 caracteres
- `presignParts` para um vídeo de outro canal lança `VIDEO_NOT_FOUND`
- `complete` com partes válidas deixa o vídeo em `processing`, `upload_id` nulo, e um job `process-video` com `id = video.id`
- `complete` com uma `ETag` incorreta lança `UPLOAD_COMPLETION_FAILED` e o vídeo continua `draft`
- `complete` cujo objeto final excede 10 GiB apaga o objeto, grava `status = failed` com `processing_error_code = 'FILE_TOO_LARGE'` e lança `FILE_TOO_LARGE`

---

### SI-03.6 — Endpoint POST /videos

**Route:** POST /videos
**Test Specs:** see `nestjs-project/specs/videos-initiate.plan.md`
**Authorization:** Authenticated (cria no próprio canal)

**Description:** Expõe o pré-cadastro do vídeo como rascunho e o início do upload multipart.

**Technical actions:**

1. Criar `src/videos/dto/initiate-upload.dto.ts` com `filename` (1–255), `mime_type` (`@IsIn` com `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska`) e `size` (inteiro, 1 a 10737418240) via class-validator (per `### API Contracts → POST /videos`, `phase-03-videos/TD-08`, `phase-02-auth/TD-06`)
2. Criar `src/videos/videos.controller.ts` (`@Controller('videos')`) com o handler `POST /videos` delegando a `VideosService.initiate` e respondendo `201` com `public_id`, `status`, `upload_id`, `part_size`, `part_count` (per `### API Contracts → POST /videos`)
3. Registrar o controller no `VideosModule` com decorators Swagger de resposta para o contrato aparecer no OpenAPI (per `openapi-docs-nestjs/TD-01`)

**Tests:** _(empty — controller sem unit test; comportamento HTTP coberto pela spec E2E de /plan-test-specs)_

**Dependencies:** SI-03.5 — `VideosService.initiate`

**Acceptance criteria:**

- `POST /videos` com token válido e `{ filename, mime_type: "video/mp4", size: 1048576 }` retorna `201` com `status: "draft"`, `public_id` de 11 caracteres, `upload_id`, `part_size` e `part_count`
- `POST /videos` com `mime_type: "image/png"` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos` com `size: 10737418241` retorna `400` com `error: "VALIDATION_ERROR"`
- `POST /videos` sem token retorna `401`

---

### SI-03.7 — Endpoint POST /videos/:publicId/upload/parts

**Route:** POST /videos/:publicId/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts-presign.plan.md`
**Authorization:** Owner

**Description:** Entrega ao cliente as URLs pré-assinadas das partes, para o navegador enviar os bytes direto ao storage.

**Technical actions:**

1. Criar `src/videos/dto/presign-parts.dto.ts` com `part_numbers` (array de 1–100 inteiros ≥ 1) (per `### API Contracts → POST /videos/:publicId/upload/parts`)
2. Adicionar o handler ao `VideosController` delegando a `VideosService.presignParts`, respondendo `200` com `parts: [{ part_number, url }]` e `expires_in` (per `phase-03-videos/TD-04`)

**Tests:** _(empty — controller sem unit test; comportamento HTTP coberto pela spec E2E de /plan-test-specs)_

**Dependencies:** SI-03.6 — controller e rascunho criado por `POST /videos`

**Acceptance criteria:**

- `POST /videos/:publicId/upload/parts` pelo dono com `{ part_numbers: [1, 2] }` retorna `200` com duas URLs apontando para o host público do storage
- O mesmo pedido feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`
- O pedido para um vídeo já em `processing` retorna `409` com `error: "VIDEO_NOT_IN_DRAFT"`
- `part_numbers` vazio ou com mais de 100 itens retorna `400` com `error: "VALIDATION_ERROR"`

---

### SI-03.8 — Endpoint GET /videos/:publicId/upload/parts

**Route:** GET /videos/:publicId/upload/parts
**Test Specs:** see `nestjs-project/specs/videos-upload-parts-list.plan.md`
**Authorization:** Owner

**Description:** Permite ao cliente descobrir quais partes já chegaram ao storage e retomar um upload interrompido.

**Technical actions:**

1. Adicionar o handler ao `VideosController` delegando a `VideosService.listParts`, respondendo `200` com `parts: [{ part_number, etag, size }]` (per `### API Contracts → GET /videos/:publicId/upload/parts`, `phase-03-videos/TD-04`)

**Tests:** _(empty — controller sem unit test; comportamento HTTP coberto pela spec E2E de /plan-test-specs)_

**Dependencies:** SI-03.7 — partes precisam poder ser enviadas para serem listadas

**Acceptance criteria:**

- Após enviar a parte 1 pela URL pré-assinada, `GET /videos/:publicId/upload/parts` pelo dono retorna `200` com um item `{ part_number: 1, etag, size }`
- Para um rascunho sem partes enviadas, retorna `200` com `parts: []`
- O pedido feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.9 — Endpoint POST /videos/:publicId/upload/complete

**Route:** POST /videos/:publicId/upload/complete
**Test Specs:** see `nestjs-project/specs/videos-upload-complete.plan.md`
**Authorization:** Owner

**Description:** Fecha o upload, dispara o processamento automático e devolve o vídeo em `processing`.

**Technical actions:**

1. Criar `src/videos/dto/complete-upload.dto.ts` com `parts` (1–10000 itens `{ part_number, etag }`, `@ValidateNested`) (per `### API Contracts → POST /videos/:publicId/upload/complete`)
2. Adicionar o handler ao `VideosController` delegando a `VideosService.complete`, respondendo `200` com `public_id` e `status: "processing"` (per `phase-03-videos/TD-05`)

**Tests:** _(empty — controller sem unit test; comportamento HTTP coberto pela spec E2E de /plan-test-specs)_

**Dependencies:** SI-03.8 — fluxo de upload completo (presign + listagem) disponível

**Acceptance criteria:**

- `POST /videos/:publicId/upload/complete` pelo dono com as partes e `ETag`s corretas retorna `200` com `status: "processing"`
- Repetir a mesma chamada retorna `409` com `error: "VIDEO_NOT_IN_DRAFT"` e não cria um segundo job
- Enviar uma `ETag` incorreta retorna `422` com `error: "UPLOAD_COMPLETION_FAILED"`, e uma nova chamada com as `ETag`s corretas em seguida retorna `200` (o vídeo permaneceu `draft`)
- O pedido feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.10 — FfmpegService (wrapper tipado de ffprobe/ffmpeg)

**Description:** Fornece ao worker um wrapper pequeno e testável sobre os binários do sistema para sondar o vídeo, normalizá-lo para MP4 com faststart e extrair a thumbnail.

**Technical actions:**

1. Instalar `ffmpeg` (pacote Debian, inclui `ffprobe`) em `nestjs-project/Dockerfile.dev` (per `phase-03-videos/TD-10`)
2. Criar `src/media/process-runner.ts` — executa um binário via `child_process.spawn` com timeout, captura de `stderr` e erro tipado em exit code ≠ 0 (per `phase-03-videos/TD-10`)
3. Criar `src/media/ffmpeg.service.ts` com `probe(path)`: `ffprobe -print_format json -show_streams -show_format`, convertido num `ProbeResult` tipado (`duration`, `width`, `height`, `video_codec`, `audio_codec`, `container`, `hasVideoStream`) (per `phase-03-videos/TD-10`, `phase-03-videos/TD-12` revision)
4. Implementar `normalize(input, output, probe)`: remux com `-c copy -movflags +faststart` quando já é MP4 H.264/AAC; caso contrário transcodifica para H.264/AAC com `+faststart` (per `phase-03-videos/TD-07`)
5. Implementar `extractThumbnail(input, output, duration)`: offset de 10% da duração com mínimo de 1 s (frame 0 se a duração for menor que 1 s), escala para 1280 px de largura mantendo proporção, saída JPEG (per `phase-03-videos/TD-10` revision)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `FfmpegService` | Unit: argumentos montados para remux vs transcode, cálculo do offset da thumbnail (incl. vídeo < 1 s), parse do JSON do ffprobe, erro em exit code ≠ 0 (spawn mockado) | `src/media/ffmpeg.service.spec.ts` |
| `FfmpegService` | Integration: binários reais sobre um clipe gerado em runtime por `ffmpeg -f lavfi` (sem fixture binária versionada) | `src/media/ffmpeg.service.integration-spec.ts` |

**Dependencies:** none

**Acceptance criteria:**

- `probe` de um clipe H.264/AAC de 3 s retorna `duration ≈ 3`, `video_codec = "h264"`, `audio_codec = "aac"` e `hasVideoStream = true`
- `probe` de um arquivo só com áudio retorna `hasVideoStream = false`
- `normalize` de um MP4 H.264/AAC produz um MP4 cujo átomo `moov` precede o `mdat` (faststart) sem recodificar
- `normalize` de um WebM VP9 produz um MP4 com vídeo H.264 e áudio AAC
- `extractThumbnail` produz um JPEG de 1280 px de largura

---

### SI-03.11 — Infra: entrypoint e container do video-worker

**Description:** Cria o segundo processo da aplicação — mesmo código, sem servidor HTTP — e o serviço `video-worker` no Compose, isolando o processamento pesado da API.

**Technical actions:**

1. Criar `src/worker.module.ts` importando apenas o necessário ao processamento (`ConfigModule`, `TypeOrmModule.forRootAsync`, `StorageModule`, `QueueModule`, `TypeOrmModule.forFeature([Video])`, `MediaModule` com `FfmpegService`) — sem controllers nem guards HTTP (per `phase-03-videos/TD-03`)
2. Criar `src/main.worker.ts` com `NestFactory.createApplicationContext(WorkerModule)` e `app.enableShutdownHooks()` (per `phase-03-videos/TD-03`, `library-refs.md` → `@nestjs/bullmq`)
3. Adicionar os scripts `start:worker` e `start:worker:dev` ao `package.json` e garantir que `nest build` emita `main.worker.js`
4. Adicionar ao `compose.yaml` o serviço `video-worker` (mesmo `Dockerfile.dev`, comando `npm run start:worker:dev`, mesmo `env_file`/environment, `depends_on` de `db`, `redis`, `minio`) (per `phase-03-videos/TD-03`)
5. Atualizar `nestjs-project/CLAUDE.md` (serviços `minio`, `redis`, `video-worker`; comando de readiness do Redis/MinIO; regra de que o worker não sobe junto com "subir o ambiente" a menos que pedido)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `WorkerModule` | Unit: compilation test (resolve DI sem providers HTTP) | `src/worker.module.spec.ts` |

**Dependencies:** SI-03.2 (StorageModule), SI-03.4 (QueueModule), SI-03.10 (FfmpegService)

**Acceptance criteria:**

- `docker compose up -d video-worker` deixa o container em execução sem abrir porta HTTP
- Os logs do `video-worker` mostram a aplicação inicializada e conectada ao Redis
- `docker compose stop video-worker` encerra o processo de forma limpa (shutdown hooks executados, sem stack trace)

---

### SI-03.12 — VideoProcessor: pipeline de processamento e tratamento de falhas

**Description:** Consome os jobs de `video-processing`, transforma o upload em MP4 reproduzível com thumbnail e metadados, e aplica a política de retry, falha definitiva e idempotência.

**Technical actions:**

1. Criar `src/media/video.processor.ts` (`@Processor('video-processing')`, `extends WorkerHost`): carrega o vídeo, sai cedo se `status ≠ processing`, baixa `videos/{id}/original` para um diretório temporário, roda `probe` e lança `UnrecoverableError` com `NO_VIDEO_STREAM`/`PROBE_FAILED` quando aplicável (per `phase-03-videos/TD-12`, `library-refs.md` → `bullmq`)
2. Na sequência: `normalize` → `putObject` em `videos/{id}/processed.mp4` → `extractThumbnail` → `putObject` em `videos/{id}/thumbnail.jpg` (chaves determinísticas, sobrescritas em reprocesso), limpando o diretório temporário em `finally` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-10`, `phase-03-videos/TD-01`)
3. Persistir `duration`, `width`, `height`, `video_codec`, `audio_codec`, `file_size`, `container` e `status = ready` num update condicional `WHERE status = 'processing'` (per `phase-03-videos/TD-12` revision)
4. Classificar erros: falhas de storage → `STORAGE_UNAVAILABLE`, ffmpeg de normalização → `TRANSCODE_FAILED`, de thumbnail → `THUMBNAIL_FAILED` — relançados para consumir retries (per `### Error Catalog → processing_error_code`)
5. Implementar `@OnWorkerEvent('failed')`: quando o erro é `UnrecoverableError` ou `job.attemptsMade >= job.opts.attempts`, update condicional para `status = failed` com `processing_error_code`, `processing_error_message` (curto, sem stack) e `processing_failed_at`; registrar o processor no `WorkerModule` (per `phase-03-videos/TD-12`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideoProcessor` | Unit: saída antecipada fora de `processing`; caminho unrecoverable; erro transitório relançado; persistência de falha só na tentativa final (storage, ffmpeg e repositório mockados) | `src/media/video.processor.spec.ts` |
| `VideoProcessor` | Integration: DB + MinIO + Redis + ffmpeg reais — clipe gerado em runtime termina `ready` com metadados e objetos `processed.mp4`/`thumbnail.jpg`; arquivo corrompido termina `failed` com `PROBE_FAILED` sem retries | `src/media/video.processor.integration-spec.ts` |

**Dependencies:** SI-03.11 (worker), SI-03.5 (vídeos chegam a `processing` via `complete`)

**Acceptance criteria:**

- Um vídeo em `processing` cujo original é um clipe válido termina em `ready` com `duration`, `width`, `height`, `video_codec`, `file_size` e `container` preenchidos
- Após o processamento, existem os objetos `videos/{id}/processed.mp4` e `videos/{id}/thumbnail.jpg`
- Um original sem stream de vídeo termina em `failed` com `processing_error_code = 'NO_VIDEO_STREAM'` após uma única tentativa
- Uma falha transitória que persiste nas 3 tentativas termina em `failed` com o código correspondente e `processing_failed_at` preenchido; nas tentativas intermediárias o vídeo continua `processing`
- Reexecutar o job de um vídeo já `ready` não altera a linha nem os objetos

---

### SI-03.13 — VideosService: leitura, URLs de mídia e reprocesso

**Description:** Completa a regra de negócio do lado da leitura — status e metadados, URLs pré-assinadas de streaming/thumbnail/download só para o dono e só quando `ready`, e o reprocesso de vídeos que falharam no processamento.

**Technical actions:**

1. Adicionar a `src/common/exceptions/domain.exception.ts` as exceções `VideoNotReadyException` (`VIDEO_NOT_READY`, 409) e `VideoNotReprocessableException` (`VIDEO_NOT_REPROCESSABLE`, 409) (per `### Error Catalog`)
2. Implementar `VideosService.getOwned(userId, publicId)` mapeando para a resposta de `GET /videos/:publicId` (sem `id` interno) (per `### API Contracts → GET /videos/:publicId`, `phase-03-videos/TD-06`)
3. Implementar `getMediaUrls(userId, publicId)`: exige `ready`; `presignGet` de `processed.mp4` (stream), `thumbnail.jpg` e `processed.mp4` com `ResponseContentDisposition: attachment; filename="{original_filename base}.mp4"` (download) (per `phase-03-videos/TD-09`, `phase-03-videos/TD-07`)
4. Implementar `reprocess(userId, publicId)`: exige `failed` e `processing_error_code ≠ 'UPLOAD_ABANDONED'`; `VideoProcessingProducer.removeFailedJob(id)`, update condicional `failed → processing` limpando os campos de erro, e `enqueue(id)` (per `phase-03-videos/TD-12`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `VideosService` | Unit: ramos de `getMediaUrls` (não pronto, não dono) e de `reprocess` (status errado, `UPLOAD_ABANDONED`) | `src/videos/videos.service.spec.ts` |
| `VideosService` | Integration: URLs de mídia usam o host público e o GET de `stream_url` com `Range` responde `206`; `download_url` responde com `Content-Disposition: attachment`; `reprocess` reenfileira com o mesmo `jobId` | `src/videos/videos.service.integration-spec.ts` |

**Dependencies:** SI-03.12 (vídeos chegam a `ready`/`failed` pelo processor)

**Acceptance criteria:**

- `getMediaUrls` de um vídeo `ready` do dono retorna três URLs pré-assinadas válidas por `expires_in` segundos
- Um GET em `stream_url` com `Range: bytes=0-1023` responde `206` com 1024 bytes
- Um GET em `download_url` responde com `Content-Disposition: attachment; filename="<nome>.mp4"`
- `getMediaUrls` de um vídeo em `processing` lança `VIDEO_NOT_READY`
- `reprocess` de um vídeo `failed` com `TRANSCODE_FAILED` deixa o vídeo em `processing`, com campos de erro nulos e um novo job enfileirado
- `reprocess` de um vídeo `failed` com `UPLOAD_ABANDONED` lança `VIDEO_NOT_REPROCESSABLE`

---

### SI-03.14 — Endpoint GET /videos/:publicId

**Route:** GET /videos/:publicId
**Test Specs:** see `nestjs-project/specs/videos-get.plan.md`
**Authorization:** Owner

**Description:** Expõe ao dono o status do ciclo (rascunho → processando → pronto/erro) e os metadados extraídos.

**Technical actions:**

1. Adicionar o handler ao `VideosController` delegando a `VideosService.getOwned`, respondendo `200` com o shape de `### API Contracts → GET /videos/:publicId` e decorators Swagger de resposta (per `phase-03-videos/TD-12`)

**Tests:** _(empty — controller sem unit test; comportamento HTTP coberto pela spec E2E de /plan-test-specs)_

**Dependencies:** SI-03.13 — `VideosService.getOwned`

**Acceptance criteria:**

- `GET /videos/:publicId` pelo dono, logo após `POST /videos`, retorna `200` com `status: "draft"` e metadados `null`
- Após o processamento, retorna `200` com `status: "ready"` e `duration`, `width`, `height`, `video_codec`, `audio_codec`, `file_size`, `container` preenchidos
- Para um vídeo que falhou, retorna `200` com `status: "failed"` e `processing_error_code`/`processing_error_message`
- O pedido feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`, e a resposta nunca inclui o `id` interno

---

### SI-03.15 — Endpoint GET /videos/:publicId/media

**Route:** GET /videos/:publicId/media
**Test Specs:** see `nestjs-project/specs/videos-media.plan.md`
**Authorization:** Owner

**Description:** Entrega as URLs de streaming (com Range), thumbnail e download do vídeo pronto, servidas direto pelo storage.

**Technical actions:**

1. Adicionar o handler ao `VideosController` delegando a `VideosService.getMediaUrls`, respondendo `200` com `stream_url`, `thumbnail_url`, `download_url` e `expires_in` (per `### API Contracts → GET /videos/:publicId/media`, `phase-03-videos/TD-09`)

**Tests:** _(empty — controller sem unit test; comportamento HTTP coberto pela spec E2E de /plan-test-specs)_

**Dependencies:** SI-03.14 — controller de leitura e vídeo processado disponível

**Acceptance criteria:**

- `GET /videos/:publicId/media` pelo dono de um vídeo `ready` retorna `200` com as três URLs e `expires_in`
- Para um vídeo em `processing`, retorna `409` com `error: "VIDEO_NOT_READY"`
- O pedido feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`
- Sem token, retorna `401`

---

### SI-03.16 — Endpoint POST /videos/:publicId/reprocess

**Route:** POST /videos/:publicId/reprocess
**Test Specs:** see `nestjs-project/specs/videos-reprocess.plan.md`
**Authorization:** Owner

**Description:** Permite ao dono reenviar para processamento um vídeo que falhou durante o processamento.

**Technical actions:**

1. Adicionar o handler ao `VideosController` delegando a `VideosService.reprocess`, respondendo `202` com `public_id` e `status: "processing"` (per `### API Contracts → POST /videos/:publicId/reprocess`, `phase-03-videos/TD-12`)

**Tests:** _(empty — controller sem unit test; comportamento HTTP coberto pela spec E2E de /plan-test-specs)_

**Dependencies:** SI-03.13 — `VideosService.reprocess`

**Acceptance criteria:**

- `POST /videos/:publicId/reprocess` pelo dono de um vídeo `failed` com `TRANSCODE_FAILED` retorna `202` com `status: "processing"`
- Para um vídeo `ready`, retorna `409` com `error: "VIDEO_NOT_REPROCESSABLE"`
- Para um vídeo `failed` com `UPLOAD_ABANDONED`, retorna `409` com `error: "VIDEO_NOT_REPROCESSABLE"`
- O pedido feito por outro usuário autenticado retorna `404` com `error: "VIDEO_NOT_FOUND"`

---

### SI-03.17 — Sweeper de uploads abandonados

**Description:** Libera o espaço de uploads que nunca foram concluídos e marca esses rascunhos como falha, para o dono ver o que aconteceu.

**Technical actions:**

1. Criar `src/media/abandoned-upload.sweeper.ts` (`@Processor('video-maintenance')`, `WorkerHost`) que seleciona vídeos `draft` com `created_at` mais antigo que `uploadTtlHours` (per `phase-03-videos/TD-12`, `### Events/Messages → video-maintenance → sweep-abandoned-uploads`)
2. Para cada vídeo: `abortMultipartUpload` quando houver `upload_id`, `deletePrefix('videos/{id}/')` e update condicional `WHERE status = 'draft'` para `status = failed`, `processing_error_code = 'UPLOAD_ABANDONED'`, `processing_failed_at = now()` — tolerando upload/objetos já inexistentes (per `phase-03-videos/TD-12`, `phase-03-videos/TD-01`)
3. Registrar no startup do worker o job recorrente horário `sweep-abandoned-uploads` usando o agendador de jobs da BullMQ — confirmar a API atual via context7 antes de implementar (não está em `library-refs.md`) — e adicionar o sweeper ao `WorkerModule` (per `phase-03-videos/TD-02`)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `AbandonedUploadSweeper` | Unit: seleção por TTL e idempotência quando o upload já foi abortado (storage e repositório mockados) | `src/media/abandoned-upload.sweeper.spec.ts` |
| `AbandonedUploadSweeper` | Integration: DB + MinIO reais — rascunho antigo com multipart aberto termina abortado e `failed`; rascunho recente permanece intacto | `src/media/abandoned-upload.sweeper.integration-spec.ts` |

**Dependencies:** SI-03.11 (worker), SI-03.5 (rascunhos com `upload_id` existem)

**Acceptance criteria:**

- Um vídeo `draft` com `created_at` anterior ao TTL termina em `failed` com `processing_error_code = 'UPLOAD_ABANDONED'` e `processing_failed_at` preenchido
- Após a varredura, o `UploadId` desse vídeo não aceita mais partes e não há objetos sob `videos/{id}/`
- Um vídeo `draft` criado dentro do TTL não é alterado
- Rodar a varredura duas vezes seguidas não gera erro nem altera vídeos já marcados
- Com o `video-worker` em execução, existe um job recorrente `sweep-abandoned-uploads` agendado em `video-maintenance`

---

### SI-03.18 — Contrato OpenAPI, sincronização do frontend e exceção de mídia no BFF

**Description:** Publica o novo contrato da API de vídeos e mantém a cópia versionada do frontend em dia, além de registrar a exceção ao BFF estrito para bytes de mídia.

**Technical actions:**

1. Rodar `npm run openapi:export` dentro do container `nestjs-api` e commitar `nestjs-project/openapi.json` com os sete endpoints de vídeo (per `openapi-docs-nestjs/TD-02`, `phase-03-videos/TD-05` revision)
2. Rodar `scripts/sync-openapi.sh` na raiz do repositório para copiar o spec para `next-frontend/openapi.json`, e `npm run openapi:types` no `next-frontend` para regenerar `next-frontend/lib/api/types.gen.ts`; commitar os dois (per `next-frontend-openapi-typing/TD-02`, `next-frontend-openapi-typing/TD-03`, `phase-03-videos/TD-05` revision)
3. Atualizar `next-frontend/CLAUDE.md` § "Talking to the NestJS API": registrar a exceção ao BFF estrito — somente bytes de mídia (PUT de partes multipart e GET de streaming/thumbnail/download) vão navegador ↔ storage via URLs pré-assinadas; toda chamada de API continua pelos Route Handlers — substituindo a nota "Media streaming will eventually come from Object Storage — TBD" (per `phase-03-videos/TD-04` revision)

**Tests:**

| Artifact | Layer | Test file |
|----------|-------|-----------|
| `openapi.json` export | Integration: o export contém os endpoints de vídeo (teste existente estendido) | `src/openapi-export.integration-spec.ts` |
| Swagger UI/JSON | E2E: `/api/docs-json` expõe `/videos` e `/videos/{publicId}/media` (teste existente estendido) | `test/swagger.e2e-spec.ts` |

**Dependencies:** SI-03.9, SI-03.14, SI-03.15, SI-03.16 — todos os endpoints precisam existir antes do export

**Acceptance criteria:**

- `nestjs-project/openapi.json` contém os paths `/videos`, `/videos/{publicId}`, `/videos/{publicId}/upload/parts`, `/videos/{publicId}/upload/complete`, `/videos/{publicId}/media` e `/videos/{publicId}/reprocess`
- `next-frontend/openapi.json` é idêntico ao `nestjs-project/openapi.json` após o sync
- A checagem de atualização do contrato no frontend (sync + regeneração sem diff em `openapi.json` e `types.gen.ts`) passa
- `next-frontend/CLAUDE.md` não contém mais a nota "TBD" sobre streaming e descreve a exceção restrita a bytes de mídia

---

## Technical Specifications

### Data Model

#### Video

| Field | Type | Constraints |
|-------|------|-------------|
| id | uuid | PK, generated (internal only — never exposed in URLs, per phase-03-videos/TD-06) |
| public_id | varchar(11) | unique, not null — random base64url, generated at pre-registration; retry on unique violation (phase-03-videos/TD-06) |
| channel_id | uuid | FK → `channels.id`, not null — owner channel |
| status | enum `video_status_enum` (`draft`, `processing`, `ready`, `failed`) | not null, default `draft` (phase-03-videos/TD-12, Decision C) |
| original_filename | varchar(255) | not null — filename declared at initiate |
| mime_type | varchar(64) | not null — declared MIME, validated against the TD-08 allowlist |
| declared_size | bigint | not null — bytes declared at initiate, ≤ 10 GiB (phase-03-videos/TD-08) |
| upload_id | varchar(255) | nullable — S3 multipart `UploadId`; set at initiate, cleared after complete or abort (phase-03-videos/TD-04, TD-05) |
| duration | numeric(10,3) | nullable — seconds; set on `processing → ready` (phase-03-videos/TD-12 revision) |
| width | integer | nullable — set on `processing → ready` |
| height | integer | nullable — set on `processing → ready` |
| video_codec | varchar(32) | nullable — set on `processing → ready` |
| audio_codec | varchar(32) | nullable — null also for videos without audio |
| file_size | bigint | nullable — bytes of the processed file; set on `processing → ready` |
| container | varchar(64) | nullable — format name; set on `processing → ready` |
| processing_error_code | varchar(64) | nullable — set only on definitive failure (phase-03-videos/TD-12) |
| processing_error_message | text | nullable — short human-readable detail, no stack traces (phase-03-videos/TD-12) |
| processing_failed_at | timestamptz | nullable (phase-03-videos/TD-12) |
| created_at | timestamptz | default now() |
| updated_at | timestamptz | default now(), updated on change |

**Relations:** `Channel` has many `Video` (one-to-many via `channel_id`); ownership is resolved as `video.channel.user_id = <authenticated user id>`.
**Indexes:** unique on `public_id`; index on `channel_id`; index on (`status`, `created_at`) for the abandoned-upload sweeper (phase-03-videos/TD-12).
**Object storage keys (not columns, derived from `id`, per phase-03-videos/TD-01):** `videos/{id}/original`, `videos/{id}/processed.mp4`, `videos/{id}/thumbnail.jpg` in a single bucket.

### API Contracts

All endpoints require a valid access token (global JWT guard, no `@Public()`), resolve the video by `public_id`, and are owner-scoped (phase-03-videos/TD-09 revision). Errors use the inherited `{ statusCode, error, message }` envelope (phase-02-auth/TD-07).

#### POST /videos (SI-03.6)

Pre-registers the video as `draft` and initiates the S3 multipart upload (phase-03-videos/TD-05, TD-04).

**Request headers:**
- Content-Type: application/json
- Authorization: Bearer {access_token}

**Request body:**
- filename: string, required — 1–255 characters
- mime_type: string, required — one of `video/mp4`, `video/quicktime`, `video/webm`, `video/x-matroska` (phase-03-videos/TD-08)
- size: integer, required — bytes, 1 to 10737418240 (10 GiB) (phase-03-videos/TD-08)

**Response 201:**
- public_id: string (11 chars)
- status: `"draft"`
- upload_id: string
- part_size: integer — bytes per part (config, default 67108864 = 64 MiB)
- part_count: integer — `ceil(size / part_size)`

**Error responses:**
- 400 VALIDATION_ERROR: body fails schema validation (missing field, MIME outside the allowlist, size outside 1..10 GiB)
- 401 INVALID_TOKEN: missing/invalid access token

---

#### POST /videos/:publicId/upload/parts (SI-03.7)

Issues presigned `UploadPart` URLs signed with the browser-reachable storage endpoint (phase-03-videos/TD-01, TD-04).

**Request body:**
- part_numbers: integer[], required — 1–100 entries, each 1..`part_count`

**Response 200:**
- parts: `[{ part_number: integer, url: string }]`
- expires_in: integer — seconds (config, default 3600)

**Error responses:**
- 400 VALIDATION_ERROR: invalid `part_numbers`
- 404 VIDEO_NOT_FOUND: no video with this `public_id` owned by the caller
- 409 VIDEO_NOT_IN_DRAFT: video is no longer accepting parts

---

#### GET /videos/:publicId/upload/parts (SI-03.8)

Lists parts already stored (`ListParts`) so the client can resume (phase-03-videos/TD-04).

**Response 200:**
- parts: `[{ part_number: integer, etag: string, size: integer }]`

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_IN_DRAFT

---

#### POST /videos/:publicId/upload/complete (SI-03.9)

Completes the multipart upload, checks the real size with `HeadObject`, moves `draft → processing` and enqueues processing (phase-03-videos/TD-05, TD-08, TD-12).

**Request body:**
- parts: `[{ part_number: integer, etag: string }]`, required — 1..10000 entries (server sorts ascending by `part_number` before `CompleteMultipartUpload`)

**Response 200:**
- public_id: string
- status: `"processing"`

**Error responses:**
- 400 VALIDATION_ERROR: invalid `parts`
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_IN_DRAFT: already completed (idempotent re-call does not enqueue a second job — `jobId = videoId`)
- 413 FILE_TOO_LARGE: stored object exceeds 10 GiB (object deleted, video moved to `failed`)
- 422 UPLOAD_COMPLETION_FAILED: storage rejected the part list (missing part or wrong ETag); the upload stays in `draft` so the client can retry

---

#### GET /videos/:publicId (SI-03.14)

Returns status and metadata.

**Response 200:**
- public_id: string
- status: `"draft" | "processing" | "ready" | "failed"`
- original_filename: string
- duration: number | null
- width: integer | null
- height: integer | null
- video_codec: string | null
- audio_codec: string | null
- file_size: integer | null
- container: string | null
- processing_error_code: string | null
- processing_error_message: string | null
- created_at: string (ISO-8601)

**Error responses:**
- 404 VIDEO_NOT_FOUND

---

#### GET /videos/:publicId/media (SI-03.15)

Issues short-lived presigned GET URLs for streaming (HTTP Range), thumbnail and download (phase-03-videos/TD-09, TD-07).

**Response 200:**
- stream_url: string — presigned GET of `videos/{id}/processed.mp4`
- thumbnail_url: string — presigned GET of `videos/{id}/thumbnail.jpg`
- download_url: string — presigned GET of `processed.mp4` with `ResponseContentDisposition: attachment; filename="{original_filename base}.mp4"`
- expires_in: integer — seconds (config, default 3600)

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_READY: status is not `ready`

---

#### POST /videos/:publicId/reprocess (SI-03.16)

Re-runs processing for a video that failed during processing (phase-03-videos/TD-12 transition `failed → processing`).

**Response 202:**
- public_id: string
- status: `"processing"`

**Error responses:**
- 404 VIDEO_NOT_FOUND
- 409 VIDEO_NOT_REPROCESSABLE: status is not `failed`, or `processing_error_code` is `UPLOAD_ABANDONED` (no original to reprocess)

### Authorization Matrix

| Endpoint | Anonymous | Authenticated (non-owner) | Owner |
|----------|-----------|---------------------------|-------|
| POST /videos | ✗ (401) | ✓ (creates in own channel) | ✓ |
| POST /videos/:publicId/upload/parts | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId/upload/parts | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| POST /videos/:publicId/upload/complete | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| GET /videos/:publicId/media | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |
| POST /videos/:publicId/reprocess | ✗ (401) | ✗ (404 VIDEO_NOT_FOUND) | ✓ |

Non-owners get 404 (not 403) so a `public_id` never confirms another user's video exists. Public/anonymous access is out of this phase (phase-03-videos/TD-09 revision → Phases 04/05).

### Error Catalog

HTTP errors (inherited envelope `{ statusCode, error, message }`, phase-02-auth/TD-07; thrown as domain exceptions, mapped by `DomainExceptionFilter`):

| errorCode | HTTP | Trigger |
|-----------|------|---------|
| VIDEO_NOT_FOUND | 404 | `public_id` does not exist or the video belongs to another channel |
| VIDEO_NOT_IN_DRAFT | 409 | Part presign, part listing or complete called when status ≠ `draft` |
| VIDEO_NOT_READY | 409 | Media URLs requested while status ≠ `ready` |
| VIDEO_NOT_REPROCESSABLE | 409 | Reprocess requested while status ≠ `failed`, or failure was `UPLOAD_ABANDONED` |
| FILE_TOO_LARGE | 413 | `HeadObject` at complete reports more than 10 GiB (phase-03-videos/TD-08) |
| UPLOAD_COMPLETION_FAILED | 422 | `CompleteMultipartUpload` rejected the part list (missing part / ETag mismatch) |
| VALIDATION_ERROR | 400 | Request DTO validation failure (existing `ValidationExceptionFilter`) |

Processing error codes (persisted in `processing_error_code` on definitive failure and exposed by `GET /videos/:publicId`; not HTTP errors — phase-03-videos/TD-12):

| processing_error_code | Set by | Trigger | Retried? |
|-----------------------|--------|---------|----------|
| NO_VIDEO_STREAM | Worker | ffprobe finds no video stream | No — `UnrecoverableError` |
| PROBE_FAILED | Worker | ffprobe cannot read the file (corrupt/unsupported) | No — `UnrecoverableError` |
| TRANSCODE_FAILED | Worker | ffmpeg remux/transcode exits non-zero | Yes, until attempts exhausted |
| THUMBNAIL_FAILED | Worker | ffmpeg frame extraction exits non-zero | Yes, until attempts exhausted |
| STORAGE_UNAVAILABLE | Worker | Storage read/write fails (timeout/network) | Yes, until attempts exhausted |
| FILE_TOO_LARGE | API (complete) | `HeadObject` reports more than 10 GiB; object deleted, request answered with 413 | n/a |
| UPLOAD_ABANDONED | Sweeper | `draft` row older than the upload TTL without "complete" | n/a |

### Events/Messages

#### video-processing → process-video

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService` on `POST /videos/:publicId/upload/complete` and `POST /videos/:publicId/reprocess` (per `phase-03-videos/TD-05`, `phase-03-videos/TD-12`)
**Consumer:** `VideoProcessor` (`@Processor('video-processing')`, `WorkerHost`) running in the `video-worker` container (per `phase-03-videos/TD-02`, `phase-03-videos/TD-03`)
**Trigger:** the video moved `draft → processing` (upload completed) or `failed → processing` (reprocess)
**Job options:** `jobId = videoId`; `attempts: 3`; `backoff: { type: 'exponential', delay: 30_000 }` (per `phase-03-videos/TD-12`)
**Processing steps:** ffprobe → (remux with `-movflags +faststart` if already H.264/AAC MP4, else transcode to H.264/AAC MP4) → write `processed.mp4` → extract thumbnail at 10% of duration (min 1 s; first frame if shorter than 1 s), JPEG 1280 px wide → write `thumbnail.jpg` → persist metadata and `status = ready` (per `phase-03-videos/TD-07`, `phase-03-videos/TD-10`, `phase-03-videos/TD-12`)
**Delivery semantics:** at-least-once (BullMQ); made effectively-once by `jobId` dedup, deterministic output keys and conditional `UPDATE … WHERE status = 'processing'` (per `phase-03-videos/TD-12`)

#### video-maintenance → sweep-abandoned-uploads

**Payload:**

```json
{}
```

**Producer:** BullMQ repeatable job registered by the worker at startup (hourly) (per `phase-03-videos/TD-12`, `phase-03-videos/TD-02`)
**Consumer:** `AbandonedUploadSweeper` in the `video-worker` container
**Trigger:** schedule; selects `status = 'draft'` rows with `created_at` older than the upload TTL (config, default 24 h)
**Effect per row:** `AbortMultipartUpload` (if `upload_id`), delete objects under `videos/{id}/`, set `status = failed`, `processing_error_code = UPLOAD_ABANDONED`, `processing_failed_at = now()`; row kept (per `phase-03-videos/TD-12`)
**Delivery semantics:** at-least-once; idempotent (conditional `WHERE status = 'draft'`, abort/delete tolerate missing upload/objects)

---

## Dependency Map

```
SI-03.1 (root — MinIO, Redis, config, deps)
├── SI-03.2 — depends on SI-03.1 (storage precisa do MinIO/bucket e do storageConfig)
└── SI-03.4 — depends on SI-03.1 (fila precisa do Redis e do queueConfig)
SI-03.3 (root, independent — entidade Video + migration)
SI-03.10 (root, independent — FfmpegService)

SI-03.5 — depends on SI-03.2 + SI-03.3 + SI-03.4 (serviço de upload usa storage, entidade e produtor)
└── SI-03.6 — POST /videos
    └── SI-03.7 — POST /videos/:publicId/upload/parts
        └── SI-03.8 — GET /videos/:publicId/upload/parts
            └── SI-03.9 — POST /videos/:publicId/upload/complete

SI-03.11 — depends on SI-03.2 + SI-03.4 + SI-03.10 (worker monta storage, fila e ffmpeg)
├── SI-03.12 — depends on SI-03.11 + SI-03.5 (processor consome jobs criados pelo complete)
│   └── SI-03.13 — depends on SI-03.12 (leitura/mídia/reprocesso dependem de vídeos ready/failed)
│       ├── SI-03.14 — GET /videos/:publicId
│       │   └── SI-03.15 — GET /videos/:publicId/media
│       └── SI-03.16 — POST /videos/:publicId/reprocess
└── SI-03.17 — depends on SI-03.11 + SI-03.5 (sweeper roda no worker sobre rascunhos com upload_id)

SI-03.18 — depends on SI-03.9 + SI-03.14 + SI-03.15 + SI-03.16 (export do contrato só após todos os endpoints)
```

---

## Deliverables

- [ ] SI-03.1 — Infra: MinIO, Redis, configuração e dependências
- [ ] SI-03.2 — StorageModule (clientes S3 e operações de objeto)
- [ ] SI-03.3 — Entidade Video, migration e gerador de public_id
- [ ] SI-03.4 — QueueModule e produtor de processamento
- [ ] SI-03.5 — VideosService: pré-cadastro e ciclo do upload
- [ ] SI-03.6 — Endpoint POST /videos
- [ ] SI-03.7 — Endpoint POST /videos/:publicId/upload/parts
- [ ] SI-03.8 — Endpoint GET /videos/:publicId/upload/parts
- [ ] SI-03.9 — Endpoint POST /videos/:publicId/upload/complete
- [ ] SI-03.10 — FfmpegService (wrapper tipado de ffprobe/ffmpeg)
- [ ] SI-03.11 — Infra: entrypoint e container do video-worker
- [ ] SI-03.12 — VideoProcessor: pipeline de processamento e tratamento de falhas
- [ ] SI-03.13 — VideosService: leitura, URLs de mídia e reprocesso
- [ ] SI-03.14 — Endpoint GET /videos/:publicId
- [ ] SI-03.15 — Endpoint GET /videos/:publicId/media
- [ ] SI-03.16 — Endpoint POST /videos/:publicId/reprocess
- [ ] SI-03.17 — Sweeper de uploads abandonados
- [ ] SI-03.18 — Contrato OpenAPI, sincronização do frontend e exceção de mídia no BFF

**Full test suites:**

- [ ] Backend tests pass (`cd nestjs-project && docker compose exec nestjs-api npm test -- --runInBand`)
- [ ] E2E tests pass (`cd nestjs-project && docker compose exec nestjs-api npm run test:e2e`)
- [ ] Type/compilation checks pass (`cd nestjs-project && docker compose exec nestjs-api npx tsc --noEmit`)
- [ ] Lint passes (`cd nestjs-project && docker compose exec nestjs-api npm run lint`)
- [ ] Frontend type check passes after the contract sync (`cd next-frontend && docker compose exec next-frontend npx tsc --noEmit`)
