# Gov-Agent MVP Acceptance Matrix

| ID | Criterion | Owner | Test IDs | Required gates | Status |
| --- | --- | --- | --- | --- | --- |
| AC-01 | Kalimat bebas dirutekan ke PPID Agent | Gov-Agent runtime | `RT-ROUTE-01`, `E2E-PPID-01` | `gov_local,hosted,adapter,e2e` | not_run |
| AC-02 | PPID Agent memilih skill yang tepat | Gov-Agent runtime | `RT-SKILL-01`, `E2E-PPID-01` | `gov_local,hosted,e2e` | not_run |
| AC-03 | Jawaban prosedural menggunakan RAG PPID | Gov-Agent retrieval | `RT-RAG-01`, `E2E-PPID-02` | `gov_local,hosted,worker,e2e` | not_run |
| AC-04 | Jawaban prosedural menampilkan sumber | Gov-Agent projection | `RT-CITATION-01`, `UI-CITATION-01`, `E2E-PPID-02` | `gov_local,hosted,worker,e2e` | not_run |
| AC-05 | Runtime tidak membuat klaim tanpa evidence | Gov-Agent runtime | `RT-RAG-02`, `E2E-NO-EVIDENCE-01` | `gov_local,hosted,worker,e2e` | not_run |
| AC-06 | Knowledge instansi lain tidak bocor | Gov-Agent retrieval | `SEC-RAG-01` | `gov_local,hosted` | not_run |
| AC-07 | Data dikumpulkan dan divalidasi bertahap | Gov-Agent runtime/UI | `RT-FIELD-01`, `UI-FIELD-01` | `gov_local,e2e` | not_run |
| AC-08 | Review dan konfirmasi mendahului pengajuan | Gov-Agent runtime/UI | `RT-CONFIRM-01`, `UI-CONFIRM-01` | `gov_local,e2e` | not_run |
| AC-09 | Permohonan dibuat melalui MCP sistem PPID nyata | PPID adapter | `MCP-CREATE-01`, `INT-CREATE-01` | `ppid_local,adapter,e2e` | not_run |
| AC-10 | Nomor permohonan berasal dari respons PPID | Cross-repository | `INT-TICKET-01`, `E2E-PPID-02` | `ppid_local,adapter,e2e` | not_run |
| AC-11 | Status terbaru diambil melalui MCP | Cross-repository | `MCP-STATUS-01`, `INT-STATUS-01`, `E2E-PPID-01` | `ppid_local,adapter,e2e` | not_run |
| AC-12 | Kegagalan tidak diproyeksikan sebagai sukses | Gov-Agent runtime | `RT-FAILURE-01`, `MCP-FAILURE-01` | `gov_local,adapter,e2e` | not_run |
| AC-13 | Konteks agent lain hanya dibuka setelah consent | Gov-Agent runtime | `RT-CONSENT-01`, `DB-HANDOFF-01` | `gov_local,hosted,e2e` | not_run |
| AC-14 | Admin PPID tidak dapat mengubah tenant lain | Gov-Agent access control | `SEC-TENANT-01` | `gov_local,hosted,advisors` | not_run |
| AC-15 | Test, publish, rollback, dan reindex terbukti | Gov-Agent control plane | `MGMT-LIFECYCLE-01`, `ACC-GATE-01` | `gov_local,hosted,ollama,worker,e2e,advisors` | not_run |
| AC-16 | Keputusan administratif tetap milik petugas | PPID officer boundary | `MCP-CAPABILITY-01`, `PPID-OFFICER-01` | `ppid_local,adapter,e2e` | not_run |

## Failure Mode Specification

The following failure behaviors are implemented and verified by the PPID MCP
plane separation (Task 11):

| Condition | Behavior | Acceptance link |
|---|---|---|
| PPID stack stops | Platform `/api/health` remains live | AC-12 |
| PPID MCP unhealthy | Citizen-facing response: service temporarily unavailable | AC-12 |
| Single PPID failure | Other institutions and agents continue operating | AC-06 |
| PPID returns | Health and discovery recover without restarting Platform | AC-12 |
| Unknown mutation | Reconciled; never automatically resubmitted | AC-12 |
| PPID unavailability | Does not mean record/request does not exist | AC-12 |
