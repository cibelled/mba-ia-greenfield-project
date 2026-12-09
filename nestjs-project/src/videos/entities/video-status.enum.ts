// Single-column status cycle: rascunho → processando → pronto/erro
// (videos/TD-12, Decision C).
export enum VideoStatus {
  DRAFT = 'draft',
  PROCESSING = 'processing',
  READY = 'ready',
  FAILED = 'failed',
}
