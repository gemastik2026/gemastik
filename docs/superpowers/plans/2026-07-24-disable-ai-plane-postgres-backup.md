# Disable AI Plane Postgres Backup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove the background `postgres-backup` container service from `systems/ai-plane/compose.yml` on the AI server, while keeping manual backup scripts and updating cutover verification scripts & operational documentation.

**Architecture:** Remove `postgres-backup` container declaration from compose and update verification scripts & operational documentation. Manual backup/restore scripts (`systems/ai-plane/scripts/backup.sh` and `restore.sh`) are preserved in the repository for ad-hoc usage.

**Tech Stack:** Docker Compose, Node.js, Markdown documentation

---

### Task 1: Remove postgres-backup Service from Compose

**Files:**
- Modify: `systems/ai-plane/compose.yml:150-165`

- [ ] **Step 1: Inspect postgres-backup block in compose.yml**

Run: `view_file` on `systems/ai-plane/compose.yml` around lines 145-173 to confirm line range of `postgres-backup`.

- [ ] **Step 2: Remove postgres-backup service block**

Remove lines 150-165 from `systems/ai-plane/compose.yml` containing the `postgres-backup` service definition:

```yaml
  postgres-backup:
    <<: *runtime
    user: "${AI_PLANE_UID:?AI_PLANE_UID required}:${AI_PLANE_GID:?AI_PLANE_GID required}"
    image: "postgres:16.6-bookworm"
    env_file: ["${AI_PLANE_ENV_FILE:-.env}"]
    environment:
      HOME: /tmp
    entrypoint: ["/opt/ai-plane/backup.sh"]
    volumes:
      - "./scripts/backup.sh:/opt/ai-plane/backup.sh:ro"
      - "./scripts/restore.sh:/opt/ai-plane/restore.sh:ro"
      - "${AI_PLANE_HOME}/backups:/backups"
    depends_on:
      lightrag-postgres: { condition: service_healthy }
    read_only: true
    tmpfs: ["/tmp:size=16m"]
```

- [ ] **Step 3: Verify compose file syntax**

Run: `docker compose -f systems/ai-plane/compose.yml config > /dev/null` (or check formatting with yaml syntax validation).

- [ ] **Step 4: Commit compose file update**

```bash
git add systems/ai-plane/compose.yml
git commit -m "refactor(ai-plane): remove postgres-backup container service"
```

---

### Task 2: Update Cutover Verification Script

**Files:**
- Modify: `scripts/verify-lightrag-cutover.mjs:169-171`

- [ ] **Step 1: Locate postgres-backup check in verify-lightrag-cutover.mjs**

Inspect lines 165-175 of `scripts/verify-lightrag-cutover.mjs`.

- [ ] **Step 2: Remove postgres-backup check assertion**

Remove lines 169-171:
```javascript
  if (!content.includes("postgres-backup:")) {
    errorMessages.push("AI plane compose missing postgres-backup service");
  }
```

- [ ] **Step 3: Run verify-lightrag-cutover.mjs to test assertion**

Run: `node scripts/verify-lightrag-cutover.mjs`
Expected: Passes without `missing postgres-backup service` error.

- [ ] **Step 4: Commit script update**

```bash
git add scripts/verify-lightrag-cutover.mjs
git commit -m "fix(scripts): remove postgres-backup service check in cutover verification"
```

---

### Task 3: Update Operational Documentation

**Files:**
- Modify: `docs/operations/lightrag-ai-plane.md`

- [ ] **Step 1: Locate postgres-backup references in operational docs**

Inspect `docs/operations/lightrag-ai-plane.md` around lines 35, 53, and 171.

- [ ] **Step 2: Update documentation text and diagrams**

- In service list diagram / operator overview: Remove `postgres-backup` container service from active container list.
- In Backup section (around line 171): Update section text from "Automated backups run via `postgres-backup` container every hour to `/backups`" to "Backups are performed manually on-demand via `scripts/backup.sh` or `pg_dump`."

- [ ] **Step 3: Commit documentation updates**

```bash
git add docs/operations/lightrag-ai-plane.md
git commit -m "docs(operations): update lightrag docs for manual postgres backup workflow"
```

---

### Task 4: Final Verification

**Files:**
- Verification only

- [ ] **Step 1: Execute verification script**

Run: `node scripts/verify-lightrag-cutover.mjs`
Expected output: Cutover verification succeeds completely.

- [ ] **Step 2: Git status check**

Run: `git status`
Expected: Working tree clean, all changes committed.
