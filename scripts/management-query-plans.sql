BEGIN;

ANALYZE agents, knowledge_sources, mcp_connections, audit_events, institutions;

EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT id, name, status, updated_at
FROM agents
WHERE institution_id = '00000000-0000-4000-8000-000000000001'
  AND (name ILIKE '%test%' OR description ILIKE '%test%')
  AND status = 'draft'
ORDER BY updated_at DESC, id DESC
LIMIT 26;

EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT id, title, kind, status, updated_at
FROM knowledge_sources
WHERE institution_id = '00000000-0000-4000-8000-000000000001'
  AND is_active = true
  AND title ILIKE '%test%'
  AND kind = 'file'
  AND status = 'ready'
ORDER BY updated_at DESC, id DESC
LIMIT 26;

EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT id, name, status
FROM mcp_connections
WHERE institution_id = '00000000-0000-4000-8000-000000000001'
  AND name ILIKE '%test%'
ORDER BY name ASC, id ASC
LIMIT 26;

EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT id, action, object_type, result, created_at
FROM audit_events
WHERE institution_id = '00000000-0000-4000-8000-000000000001'
  AND created_at >= '2026-01-01'
  AND created_at < '2026-07-23'
ORDER BY created_at DESC, id DESC
LIMIT 51;

EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)
SELECT id, name, slug, status
FROM institutions
WHERE (name ILIKE '%test%' OR slug ILIKE '%test%')
  AND status = 'active'
ORDER BY name ASC, id ASC
LIMIT 26;

ROLLBACK;
