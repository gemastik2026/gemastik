# Design Document: Remove Automated Postgres Backup from AI Server

**Date**: 2026-07-24  
**Topic**: Disable AI Plane Postgres Backup Service on AI Server  
**Status**: Approved  

---

## 1. Context & Motivation

The AI plane infrastructure running on the AI server currently deploys an automated background backup service container (`postgres-backup`) defined in `systems/ai-plane/compose.yml`. 

To streamline AI server operations and conserve system resources, automated periodic postgres backups via container are no longer required on the AI server. However, manual backup and restore scripts must remain available in the repository for ad-hoc administrative maintenance.

---

## 2. Goals & Non-Goals

### Goals
- Remove the `postgres-backup` service from `systems/ai-plane/compose.yml`.
- Update `scripts/verify-lightrag-cutover.mjs` so automated cutover verification passes without expecting `postgres-backup`.
- Update operational documentation in `docs/operations/lightrag-ai-plane.md` to reflect manual backup workflows instead of background container backups.
- Preserve `systems/ai-plane/scripts/backup.sh` and `restore.sh` for ad-hoc manual invocation.

### Non-Goals
- Modifying `lightrag-postgres` database engine configuration, storage mounts, or schema.
- Changing any other AI plane services (`lightrag-adapter`, `mineru`, `vllm-reranker`).

---

## 3. Detailed Component Changes

### 3.1. Compose Configuration (`systems/ai-plane/compose.yml`)
- Remove the entire `postgres-backup` service block (lines 150–165).
- Ensure remaining service dependencies (`depends_on`) in `compose.yml` are unaffected.

### 3.2. Manual Scripts (`systems/ai-plane/scripts/`)
- Retain `systems/ai-plane/scripts/backup.sh` and `systems/ai-plane/scripts/restore.sh`.
- Ensure script paths and manual invocation instructions remain documented.

### 3.3. Verification Script (`scripts/verify-lightrag-cutover.mjs`)
- Remove assertion `if (!content.includes("postgres-backup:"))`.
- Ensure `node scripts/verify-lightrag-cutover.mjs` executes cleanly.

### 3.4. Operational Documentation (`docs/operations/lightrag-ai-plane.md`)
- Update service diagrams and container lists to exclude `postgres-backup`.
- Update the backup section to describe manual execution via `docker compose exec` or `scripts/backup.sh`.

---

## 4. Verification Plan

1. **Cutover Verification**: Run `node scripts/verify-lightrag-cutover.mjs` and verify 0 errors are reported.
2. **Compose Linting**: Validate syntax of `systems/ai-plane/compose.yml`.
3. **Documentation Review**: Ensure all references to `postgres-backup` container in `docs/operations/lightrag-ai-plane.md` are updated.
