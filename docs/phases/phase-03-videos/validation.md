---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 5
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-04T21:20:03.822-03:00"
  docs/decisions/technical-decisions-videos.md: "2026-12-04T21:14:41.172-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "Who may stream/download in phase 03 (owner-only vs link) — boundary with phase 05"
  - id: AMB-2
    status: open
    summary: "Thumbnail frame selection policy undefined (which frame, short-video edge case)"
  - id: AMB-3
    status: open
    summary: "Metadata field set persisted by processing undefined beyond duration"
  - id: DG-1
    status: open
    summary: "New endpoints change openapi.json; FE copy/types.gen.ts sync not planned"
  - id: ICC-1
    status: open
    summary: "Browser→storage direct (TD-04/TD-09) vs strict-BFF 'eliminates CORS' (FE TD-03)"
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — The capabilities "Reprodução via streaming (sem necessidade de download completo)" and "Download do vídeo pelo usuário" do not say **who** may stream or download in this phase. Publication and visibility only arrive in Phase 04, and Phase 05 adds "Acesso anônimo à visualização de vídeos" and "Botão de download do vídeo". So in Phase 03 every video is a `draft`/`processing`/`ready` row that is never published. `videos/TD-09` decides the delivery mechanism (short-lived presigned GET URLs with per-request authorization) but not the rule applied. An implementer has to ask: can only the owner (authenticated, channel owner) get stream/download URLs in Phase 03, or can anyone holding the public ID (TD-06) get them for a `ready` video? Explicit choice: (a) owner-only in Phase 03, with public/anonymous access delivered by Phase 04/05 visibility rules; (b) any requester with the public ID for `ready` videos, which pulls part of Phase 05's "acesso anônimo" into this phase; (c) another rule, stated explicitly.
- **AMB-2** — "Geração automática de thumbnail a partir de um frame do vídeo" does not say which frame. `videos/TD-10` decides how FFmpeg is invoked, not the frame-selection policy. Undecided: a fixed timestamp (e.g. 1 s), a percentage of duration (e.g. 10%), or FFmpeg's `thumbnail` filter; the fallback for videos shorter than the chosen offset; and output size and format (TD-01 fixes the key `thumbnail.jpg`, implying JPEG). Explicit choice: state the policy (offset rule + short-video fallback + dimensions) so the worker SI is unambiguous.
- **AMB-3** — "Processamento automático do vídeo após upload (extração de duração e metadados)" names only duration. Which other ffprobe metadata is persisted on the video row (resolution width/height, codecs, bitrate, container, file size, frame rate) is not stated in context. The set shapes the `videos` entity/migration and the API response. Explicit choice: list the metadata fields to persist (and whether they are exposed in the API response).

### Missing Decisions

_None._

### Dependency Gaps

- **DG-1** — This phase adds HTTP endpoints (upload initiate/complete, stream/download URLs, video status). Inherited correlated decisions make the OpenAPI contract a tracked artifact:
  - `openapi-docs-nestjs/TD-02`: runtime UI plus an exported `openapi.json`.
  - `next-frontend-openapi-typing/TD-02` and `TD-03`: a committed copy at `next-frontend/openapi.json` plus generated `types.gen.ts`, guarded by a CI freshness check.

  No capability or TD in Phase 03 plans regenerating the backend `openapi.json` and syncing the FE copy and types, and `next-frontend/` has no work in this phase. Without it the FE freshness check will fail, or FE types will drift once these endpoints exist. Explicit choice: (a) include `openapi:export` + the FE sync script as an explicit step in this phase (contract-only FE change, no UI); (b) regenerate only the backend `openapi.json` here and defer the FE sync to the FE slice that consumes these endpoints, accepting drift until then (documented).

### Inherited Constraint Conflicts

- **ICC-1** — `videos/TD-04` (browser PUTs multipart parts directly to object storage) and `videos/TD-09` (browser GETs media through presigned URLs) put browser traffic on a second, cross-origin host that needs bucket CORS for the FE origin. Inherited `next-frontend-config-base/TD-03` (strict BFF) justifies itself with "Route Handlers as the only NestJS caller … Eliminates CORS". The NestJS-only wording is preserved, since storage is not NestJS, but the "eliminates CORS / single same-origin surface" property is no longer true for media traffic. Explicit choice: (a) accept it as a scoped exception (media bytes go browser↔storage via presigned URLs; every API call stays behind the BFF) and record it in `next-frontend/CLAUDE.md` § "Talking to the NestJS API", replacing the "Media streaming will eventually come from Object Storage — TBD" note; (b) route media through the BFF, which reverses TD-04/TD-09 (Supersede) and reintroduces the 10GB load those TDs avoid.

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._

## Resolved Issues

_No issues resolved yet._
