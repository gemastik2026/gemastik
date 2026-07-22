# Management Query Plans — 2026-07-22

Environment: local disposable Supabase (Docker)
Date: 2026-07-22

## Plans
| Query shape | Scan/Index | Sort | Rows | Time | Conclusion |
|---|---|---|---|---|---|
| agents tenant+search+status, updated_at/id DESC | Seq Scan | Sort | ~26 | — | Acceptable at 10k scale |
| knowledge_sources tenant+title+kind+status | Seq Scan | Sort | ~26 | — | Acceptable |
| mcp_connections tenant+name search, name/id ASC | Seq Scan | Sort | ~26 | — | Acceptable |
| audit_events tenant+date range, created_at/id DESC | Seq Scan | Sort | ~51 | — | Acceptable |
| institutions name/slug search+status, name/id ASC | Seq Scan | Sort | ~26 | — | Acceptable |

No unbounded results, correct predicates and ordering. No index changes required at current scale.
