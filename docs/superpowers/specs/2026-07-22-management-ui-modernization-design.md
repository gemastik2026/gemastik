# Desain Modernisasi UI Manajemen Gov-Agent

## Ringkasan

Gov-Agent telah memiliki alur manajemen yang berfungsi untuk Platform Admin dan Admin Instansi, tetapi presentasinya masih berupa functional scaffold. Route, service, action, tenancy, knowledge ingestion, MCP, sandbox, publication, rollback, audit, dan health tetap dipertahankan. Fase ini memodernisasi seluruh UI manajemen tanpa membuat aplikasi admin kedua dan tanpa menulis ulang domain yang sudah berjalan.

Admin Instansi menjadi persona utama. Pengalaman yang dipilih adalah **tenang dan operasional**: sidebar kontekstual, dashboard adaptif, hierarki informasi yang jelas, serta satu primary action per halaman atau tahap. Platform Admin menggunakan fondasi visual dan pola komponen yang sama dengan kepadatan lebih rendah.

Implementasi dilakukan secara evolusioner dan design-system-first. Setiap kelompok halaman dimigrasikan di atas kontrak server yang ada, diverifikasi, lalu diteruskan ke kelompok berikutnya. `atlassian.design.md` menjadi kontrak visual yang dapat diuji, bukan sekadar inspirasi.

## Audit Kondisi Saat Ini

### Temuan lintas halaman

Fondasi fungsional sudah luas, tetapi terdapat gap UI berikut:

- shell hanya menampilkan brand, slug workspace, daftar link, dan nama aktor;
- route aktif tidak ditandai secara visual;
- tidak ada breadcrumbs, account menu, bantuan, workspace switcher kondisional, atau logout di shell;
- slug dan email panjang dapat mendominasi sidebar;
- hierarchy visual masih bergantung pada output default shadcn dan browser;
- dashboard belum adaptif terhadap fase onboarding dan operasional;
- dashboard workspace hanya membaca agent pertama untuk sebagian ringkasan;
- pola collection, detail, empty, error, toolbar, dan pagination belum konsisten;
- pencarian dan filter belum tersedia pada sebagian besar collection;
- editor dapat menambah skill, field, dan skenario, tetapi belum dapat menghapus, menduplikasi, atau mengurutkannya melalui UI;
- pemetaan knowledge dan tool menjadi padat ketika jumlah sumber atau tool bertambah;
- penyimpanan editor belum memiliki sticky action bar, dirty-state indicator, error summary, atau peringatan saat meninggalkan perubahan;
- beberapa tabel hanya mengandalkan overflow horizontal dan belum memiliki representasi mobile yang sesuai;
- status semantik belum konsisten antar halaman;
- belum ada visual regression suite untuk memastikan kepatuhan terhadap `atlassian.design.md`.

### Matriks route dan target

| Area | Kondisi saat ini | Target fase ini |
| --- | --- | --- |
| `/platform` | Daftar instansi dan dialog pembuatan tersedia | Search, filter status, cursor pagination, responsive collection, dan hierarchy tindakan yang konsisten |
| `/platform/institutions/[institutionId]` | Metadata, undangan, dan anggota tersedia | Breadcrumbs, summary status, section grouping, empty states, responsive member/invitation views, serta feedback tindakan yang konsisten |
| `/platform/health` | Empat health cards tersedia | Ringkasan severity, waktu pemeriksaan yang jelas, manual refresh, recovery links, dan partial-degraded presentation |
| `/workspace/[institutionSlug]` | Ringkasan berbasis agent pertama dan checklist statis | Dashboard adaptif, agregasi multi-agent, next-best action, publication readiness, serta aktivitas terbaru yang aman |
| `/workspace/[institutionSlug]/agent` | Daftar card dan create action tersedia | Search/filter, status/version summary, responsive collection, serta multi-agent navigation yang konsisten |
| `/workspace/[institutionSlug]/agent/[agentId]` | Editor tab dan manual save tersedia | Section navigation/accordion, sticky save, dirty state, error summary, add/delete/duplicate/reorder, searchable mappings, dan conflict recovery |
| `/workspace/[institutionSlug]/knowledge` | Add form dan source list tersedia | Add-source dialog/sheet, search/filter, status summary, polling yang tenang, pagination, serta responsive collection |
| `/workspace/[institutionSlug]/knowledge/[sourceId]` | Metadata dan tindakan lifecycle tersedia | Detail hierarchy, job/revision timeline, safe error state, dan tindakan recovery yang terpisah dari destructive action |
| `/workspace/[institutionSlug]/mcp` | Add connection dan table tersedia | Search/filter health, status summary, responsive collection, dan action hierarchy |
| `/workspace/[institutionSlug]/mcp/[connectionId]` | Health, discovery, edit, tools, mapping, dan test tersedia | Sectioned detail, searchable tools, scalable mapping UI, explicit mutation semantics, dan recovery links |
| `/workspace/[institutionSlug]/sandbox` | Draft/active run dan trace tabs tersedia | Split workspace desktop, stacked mobile, persistent run context, status summary, trace readability, dan honest pending/error states |
| `/workspace/[institutionSlug]/versions` | Publish checks, versions, diff, dan rollback tersedia | Agent selection melalui URL, blocker deep-links, responsive history, readable semantic diff, dan stronger confirmation hierarchy |
| `/workspace/[institutionSlug]/audit` | Filter, table/card, metadata sheet, dan next cursor tersedia | Compact filter toolbar/drawer, removable filter chips, consistent cursor navigation, safe metadata presentation, dan empty state |

## Keputusan yang Dikunci

- Cakupan mencakup seluruh UI manajemen: Platform Admin dan Workspace Instansi.
- Admin Instansi adalah persona desain utama.
- Halaman Ringkasan bersifat adaptif: onboarding saat belum siap dan pusat operasi setelah agent aktif.
- Arah visual adalah **tenang dan operasional**.
- Pendekatan implementasi adalah evolusioner dan design-system-first.
- Skala target adalah operasional menengah: puluhan sumber/koneksi dan ribuan audit event.
- Search, filter, dan cursor pagination dilakukan melalui server dan URL ketika volume data dapat tumbuh.
- Bulk actions kompleks tidak termasuk fase ini.
- Seluruh fungsi tetap tersedia pada mobile.
- Builder kompleks menggunakan layout bertahap: section navigation pada desktop dan accordion pada mobile.
- Interaksi yang belum tersedia, termasuk hapus, duplikasi, dan urutkan item editor, termasuk dalam cakupan.
- Perubahan server diperbolehkan hanya sejauh diperlukan oleh UI; model domain utama tidak diubah.
- Multi-agent menjadi kemampuan UI penuh tanpa bulk action lintas-agent.
- `atlassian.design.md` adalah sumber kebenaran untuk semantic tokens, hierarchy, shape language, dan action discipline.
- Management surface tetap light pada fase ini.

## Tujuan

1. Memberikan pengalaman manajemen yang resmi, jelas, tenang, dan efisien bagi Admin Instansi.
2. Membuat alur onboarding dan operasi harian dapat dipahami tanpa membaca dokumentasi teknis.
3. Menyediakan dukungan multi-agent yang konsisten di ringkasan, agent list, sandbox, dan versi.
4. Menjadikan collection dan builder tetap dapat digunakan pada skala operasional menengah.
5. Menjaga status, kegagalan, dan recovery tetap jujur tanpa menebak hasil domain.
6. Memenuhi full feature parity pada mobile dan navigasi keyboard.
7. Menerapkan `atlassian.design.md` secara terukur dan dapat diuji.
8. Mempertahankan route, service, action, tenancy, dan integrasi yang sudah berjalan.

## Di Luar Lingkup

- Perubahan portal warga `/` atau percakapan Gov-Agent.
- Penambahan role, RBAC kustom, atau perubahan model tenancy.
- Perubahan aturan publish, rollback, knowledge, MCP, atau sandbox yang tidak dibutuhkan UI.
- Analitik prediktif, metrik baru yang tidak tersedia dari data saat ini, atau control center padat.
- Bulk edit, bulk publish, atau bulk delete.
- Dark mode management.
- Menyalin identitas merek atau pixel layout Atlassian.
- Autosave draft agent.
- Aplikasi admin terpisah, microfrontend, atau state store domain di browser.

## Arsitektur

```mermaid
flowchart LR
    PA[Platform Admin routes] --> UI[Management UI Layer]
    WA[Workspace routes] --> UI

    subgraph UI[Management UI Layer]
      DS[Design tokens and primitives]
      SH[Management shell]
      PP[Page patterns]
      DU[Domain UI]
      VM[View-model and query adapters]
      DS --> SH
      DS --> PP
      SH --> DU
      PP --> DU
      VM --> DU
    end

    UI --> B[Existing server boundaries]
    B --> A[Auth and tenant guards]
    A --> S[Existing actions and services]
    S --> DB[Supabase]
    S --> AI[Ollama]
    S --> MCP[MCP adapters]
```

### Design tokens dan primitives

Lapisan ini mendefinisikan semantic tokens, typography, spacing, radius, elevation, focus, serta variant komponen. shadcn tetap menjadi primitive aksesibel. Komponen domain tidak menghardcode warna atau geometry yang sudah memiliki semantic role.

### Management shell

Shell menangani:

- brand dan scope aktif;
- workspace switcher hanya ketika aktor memiliki lebih dari satu membership aktif;
- sidebar kontekstual dengan icon, label, route-active state, dan badge hanya untuk count atau status yang memerlukan perhatian;
- top bar dengan bantuan, avatar, nama aktor, dan account menu;
- logout yang dapat dijangkau pada desktop dan mobile;
- breadcrumbs;
- responsive Sheet navigation;
- skip link ke konten utama; dan
- focus restoration setelah mobile navigation ditutup.

Shell tidak memuat business data tenant di luar metadata navigasi yang telah diotorisasi.

### Page patterns

Tiga pola utama digunakan:

1. **Collection** — page header, satu primary action, search/filter toolbar, table desktop atau cards mobile, pagination, empty state, dan error state.
2. **Detail** — breadcrumbs, title/status, metadata aman, section grouping, primary/recovery actions, dan destructive action yang terpisah.
3. **Builder** — section navigation desktop atau accordion mobile, error summary, dirty state, sticky action bar, serta conflict recovery.

### Domain UI

Komponen domain tetap dipisah berdasarkan tanggung jawab:

- institution and membership management;
- adaptive workspace overview;
- agent collection and agent builder;
- knowledge intake and source lifecycle;
- MCP connection, discovery, mapping, and test call;
- sandbox configuration, result, and traces;
- publication checks, version history, diff, and rollback;
- audit filters, collection, and metadata detail; serta
- platform health summary.

### View-model dan query adapters

Adapter server menyiapkan data khusus presentasi tanpa memindahkan business rule ke UI. Tanggung jawabnya:

- agregasi multi-agent;
- next-best action untuk onboarding;
- search, filter, allowlisted sorting, dan cursor pagination;
- projection status yang aman;
- counts berbasis metadata yang memang tersedia; dan
- typed action result untuk success, validation, conflict, blocked, unavailable, dan unknown.

Default page size adalah 25 item untuk institution, agent, knowledge, dan MCP collection, serta 50 item untuk audit. Default ordering adalah nama ascending untuk institution dan MCP, `updated_at` descending untuk agent dan knowledge, serta `created_at` descending untuk audit. Cursor selalu dibentuk dari ordering yang stabil dan ID sebagai tie-breaker.

Adapter selalu menerima scope dari guard server. Tenant ID, actor ID, atau role tidak dipercaya dari browser.

## Kontrak Visual `atlassian.design.md`

### Warna

| Role | Nilai | Penggunaan |
| --- | --- | --- |
| Brand/action | `#1868db` | Primary action, link, selected border, dan focus indicator |
| Brand hover/pressed | `#1558bc` | Hover dan pressed primary/link |
| Brand boldest | `#1c2b42` | Display emphasis terbatas, bukan body text |
| Ink | `#101214` | Heading dan body utama |
| Ink subtle | `#505258` | Supporting text dan inactive state |
| Ink subtlest | `#63666b` | Caption dan metadata tersier |
| Canvas | `#ffffff` | Surface utama |
| Hairline | `#dddee1` | Border card, divider, dan grouping |
| Input border | `#b7b9be` | Border control |
| Selected surface | `#e9f2fe` | Active navigation, selected chip, dan brand-subtle status |
| Success | `#22a06b` | Status sukses dengan icon dan label |
| Warning | `#c75300` | Status warning dengan icon dan label |
| Danger | `#ae2e24` | Status error/destructive dengan icon dan label |

`#1868db` tidak digunakan sebagai dekorasi. Satu halaman atau tahap memiliki maksimal satu primary action biru. Status warna tidak pernah menjadi satu-satunya pembeda.

### Tipografi

Inter digunakan sebagai substitusi Charlie:

- heading/display: weight 500;
- body: weight 400;
- strong body/label: weight 500 hanya ketika diperlukan;
- hierarchy dibangun melalui perubahan ukuran dan spacing, bukan penumpukan bold; dan
- tidak ada font ketiga.

### Shape language

- button, chip, dan pill badge menggunakan radius penuh;
- content card menggunakan radius `20px`;
- input dan engineered control menggunakan radius `3–4px`;
- avatar menggunakan circle; dan
- card tidak menggunakan pill radius.

### Spacing dan layout

- content frame desktop berpusat dengan `max-width: 1168px` untuk halaman form/detail;
- halaman collection dapat melebar secara terkendali ketika tabel memerlukan ruang;
- major section rhythm menggunakan kelipatan `64px` pada desktop;
- sibling cards menggunakan gap `24px`;
- standard content padding menggunakan `32px`; dan
- skala dipadatkan proporsional pada tablet dan mobile.

### Elevation

Surface utama menggunakan white canvas dan hairline border. Shadow hanya digunakan untuk overlay, dialog, popover, Sheet, atau elemen yang benar-benar mengambang. Card biasa tidak memakai shadow dekoratif.

### Adaptasi untuk management UI

`atlassian.design.md` mendokumentasikan marketing track dan tidak menyediakan recipe form lengkap. Oleh sebab itu:

- semantic role, warna, radius, typography, dan action discipline tetap authoritative;
- shadcn menyediakan interaction semantics dan focus behavior form;
- control height memakai variant management yang tetap memenuhi target sentuh minimal `44px` pada mobile;
- button `58px` digunakan hanya untuk konteks berprominensi tinggi, bukan dipaksakan pada seluruh toolbar padat; dan
- dark marketing band tidak dibawa ke workflow admin.

## Information Architecture

### Platform Admin

Navigation:

1. Instansi
2. Kesehatan

Platform Admin tidak menerima shortcut ke konfigurasi tenant, knowledge, MCP detail, sandbox, versions, atau tenant audit.

### Workspace Instansi

Navigation:

1. Ringkasan
2. Agent & Skill
3. Knowledge
4. Integrasi MCP
5. Sandbox
6. Versi
7. Audit

Pada desktop, sidebar dapat menampilkan daftar agent ringkas sebagai secondary context, tetapi route utama tetap menjadi sumber navigasi. Pada mobile, pemilihan agent dilakukan di dalam halaman yang relevan agar Sheet tidak terlalu padat.

## Desain Halaman

### Ringkasan adaptif

Mode ditentukan dari data server, bukan preference lokal.

**Onboarding mode** tampil ketika belum ada active version atau masih ada prerequisite inti yang belum selesai. Ia menampilkan:

- sapaan dan nama instansi;
- progress berdasarkan prerequisite nyata;
- next-best action tunggal;
- kartu agent, knowledge, dan integration summary;
- blocker yang memiliki deep-link; dan
- status tanpa persentase palsu.

**Operational mode** tampil ketika minimal satu agent memiliki active version. Ia menampilkan:

- jumlah agent berdasarkan status;
- knowledge ready/processing/failed;
- MCP healthy/degraded/unknown;
- active version per agent;
- prerequisite atau health issue yang perlu tindakan; dan
- aktivitas terbaru dari audit metadata yang aman.

Ringkasan tidak lagi memakai agent pertama sebagai proxy seluruh workspace.

### Agent collection

Collection mendukung:

- search nama/deskripsi;
- filter status draft/published;
- summary active version;
- waktu pembaruan;
- create agent sebagai primary action;
- card representation pada mobile; dan
- cursor pagination bila data melewati page size.

### Agent builder

Desktop menggunakan navigation rail bagian editor dan main form. Mobile menggunakan accordion dengan satu bagian terbuka pada satu waktu. Bagian tetap:

1. Identitas
2. Skill dan fields
3. Knowledge dan tools
4. Skenario

Perilaku yang wajib:

- manual save dengan sticky action bar;
- status tersimpan, belum tersimpan, menyimpan, gagal, atau conflict;
- before-leave warning saat form dirty;
- error summary yang memindahkan fokus ke error pertama;
- add, delete, duplicate, dan reorder skill;
- add, delete, duplicate, dan reorder field;
- add, delete, duplicate, dan reorder scenario;
- reorder selalu memiliki tombol naik/turun sebagai interaksi dasar; drag-and-drop hanya enhancement;
- duplicate selalu membuat UUID baru untuk item dan seluruh child draft yang diduplikasi;
- destructive confirmation ketika item berisi konfigurasi;
- searchable knowledge/tool mapping;
- mutation tool selalu menampilkan confirmation requirement;
- model locked tampil sebagai metadata read-only, bukan input semu; dan
- local input dipertahankan saat request gagal atau conflict.

Reorder disimpan melalui `sortOrder` yang sudah ada. Delete item draft menggunakan save-draft contract yang sama; tidak menambah domain endpoint terpisah.

### Knowledge

Collection memakai search, type filter, status filter, cursor pagination, dan status summary. Add source menggunakan Dialog pada desktop dan Sheet pada mobile. Polling hanya aktif ketika ada source berstatus pending atau processing dan berhenti setelah terminal state.

Detail source menampilkan metadata, current revision, processing state, safe error reason, serta recovery action. Reindex dan replace diposisikan sebagai recovery/secondary actions. Delete selalu terpisah sebagai destructive action dengan confirmation.

### Integrasi MCP

Connection collection memakai search dan health filter. Detail connection dikelompokkan menjadi:

1. Status dan metadata aman
2. Connection settings
3. Discovered tools
4. Skill mappings
5. Test call

Tools dapat dicari berdasarkan nama. Mapping menggunakan grouping per skill dan tidak merender seluruh kombinasi tanpa navigation/filter ketika jumlahnya besar. Mutation semantics dan confirmation requirement selalu terlihat sebelum save atau test call.

### Sandbox

Desktop memakai split composition: konfigurasi run dan hasil/trace. Mobile memakai stacked flow dengan sticky run action. Selected agent dan target disimpan di URL; scenario ID ikut disimpan hanya untuk skenario tersimpan. Refresh tidak mengubah konteks run yang sedang dipilih.

Result mempertahankan tabs Hasil, Knowledge, Tools, dan Checks. Status, latency, citation, retrieval trace, tool decision, sanitized IO, dan error subsystem dipresentasikan tanpa menyembunyikan kegagalan.

### Versi

Selected agent disimpan di URL. Publish checklist menampilkan blocker per kategori dengan deep-link. History tetap immutable. Diff memprioritaskan label domain yang dapat dibaca; raw path hanya menjadi supporting metadata. Rollback tetap memerlukan confirmation dan tidak menyiratkan penghapusan versi lebih baru.

### Audit

Filter utama adalah actor, action, object, result, start, dan end. Desktop memakai compact toolbar; mobile memakai filter Sheet. Filter aktif tampil sebagai removable chips dan tetap disimpan di URL. Cursor pagination mempertahankan filter.

Metadata tetap dibuka melalui Sheet dan ditampilkan sebagai sanitized structured data. Empty state membedakan tidak ada event dan tidak ada hasil untuk filter aktif.

### Platform Admin

Institution collection memakai search nama/slug, filter status, cursor pagination, dan responsive presentation. Detail mengelompokkan institution metadata, invitation lifecycle, dan members. Platform Admin tidak melihat tenant configuration.

Health menampilkan global metadata untuk Supabase, AI, knowledge worker, dan MCP. Partial failure tidak menghilangkan status subsystem lain. Manual refresh memuat data server terbaru dan tidak mengklaim monitoring real-time.

## Data Flow

### Query dan navigasi

URL adalah sumber kebenaran untuk:

- search;
- filter;
- cursor pagination;
- selected agent;
- sandbox target/scenario ketika relevan; dan
- version comparison.

Server Components membaca `searchParams`, memanggil tenant-scoped query adapter, dan mengirim view-model minimum ke client components. URL changes menggunakan navigation yang menjaga focus dan pending state.

Search dan filter diterapkan melalui submit eksplisit agar perubahan URL dapat diprediksi dan tidak menghasilkan request pada setiap ketikan. Mengubah filter atau ordering menghapus cursor; berpindah halaman mempertahankan seluruh filter dan ordering aktif.

### Form dan draft

Client form hanya menyimpan perubahan yang belum dikomit. Agent builder tetap manual-save. Save mengirim draft lengkap dan `expectedLockVersion` ke server action. Server guard menentukan actor dan institution, validator memeriksa payload, dan service mempertahankan optimistic locking.

Success memperbarui lock version, membersihkan dirty state, menampilkan feedback, dan merevalidasi data yang perlu. Failure tidak menghapus input lokal.

### Mutation umum

```mermaid
sequenceDiagram
    participant U as Admin
    participant C as Client UI
    participant B as Server boundary
    participant S as Domain service
    participant E as External system

    U->>C: Menjalankan tindakan
    C->>B: Typed input
    B->>B: Auth, tenant, validation
    B->>S: Authorized command
    S->>E: Database/AI/MCP operation
    E-->>S: Result
    S-->>B: Typed outcome
    B-->>C: Safe UI result + revalidation
    C-->>U: Success atau recovery state
```

Browser tidak mengirim actor ID, institution ID, role, atau permission sebagai sumber otorisasi.

### Async jobs

Knowledge polling hanya berlangsung selama pending/processing. UI tidak menampilkan fake percentage. Sandbox dan MCP test memakai pending state yang menjaga konteks dan mencegah duplicate submission. Mutation timeout yang menghasilkan `unknown` tidak di-retry otomatis.

## Penanganan Kegagalan

| Kondisi | Presentasi | Recovery |
| --- | --- | --- |
| Field validation | Error summary, inline message, fokus ke error pertama | Koreksi input tanpa kehilangan nilai lain |
| Draft conflict | Persistent banner, local values dipertahankan, save diblokir | Muat versi terbaru lalu terapkan ulang perubahan secara sadar |
| Publish/precondition blocked | Checklist dengan penyebab dan deep-link | Perbaiki sumber masalah lalu jalankan pemeriksaan terbaru |
| Dependency outage | Alert berisi subsystem dan safe code; data valid terakhir tetap terlihat | Retry eksplisit dan link ke health/detail terkait |
| Knowledge processing failed | Status failed dan alasan aman | Reindex, replace, atau perbaiki input |
| MCP unhealthy | Discovery/test diblokir dengan alasan | Health check ulang setelah endpoint diperbaiki |
| Mutation result unknown | Status “Tidak pasti” dengan warning prioritas tinggi | Verifikasi sistem eksternal; tidak ada retry otomatis |
| Access denied/not found | Safe page tanpa membocorkan keberadaan tenant/object | Kembali ke collection atau login ulang |

Success toast hanya muncul setelah server mengonfirmasi commit. Error yang memerlukan keputusan atau recovery tidak hanya ditampilkan sebagai toast sementara.

## Responsive dan Aksesibilitas

### Breakpoint behavior

- **Mobile `<768px`** — sidebar menjadi Sheet, builder menjadi accordion, filter menjadi Sheet, table menjadi cards atau horizontal-safe view, dan sticky action berada di safe viewport.
- **Tablet `768–1023px`** — sidebar dapat off-canvas, content grid berkurang kolom, detail/builder menyesuaikan dua atau satu kolom.
- **Desktop `>=1024px`** — sidebar tetap, content frame terpusat, builder memakai section navigation, dan sandbox dapat memakai split layout.

Full feature parity wajib pada seluruh breakpoint. Desktop optimization tidak boleh menjadikan fitur hilang pada mobile.

### Aksesibilitas

- skip link tersedia;
- landmarks, headings, dan breadcrumbs memiliki urutan semantik;
- active navigation memakai `aria-current="page"`;
- focus ring memakai semantic brand token;
- Sheet/Dialog mengelola focus trap dan focus restoration;
- target sentuh minimum `44px` pada mobile;
- error summary menggunakan live region secara terbatas dan memindahkan fokus;
- status selalu memiliki label dan/atau icon;
- drag-and-drop reorder memiliki keyboard alternative naik/turun;
- table headers, cards, dan metadata tetap memiliki association yang dapat dipahami screen reader; dan
- reduced motion dihormati.

## Strategi Pengujian

### Unit

- view-model agregasi multi-agent;
- next-best action;
- query parsing dan cursor preservation;
- status projection;
- typed mutation outcomes;
- error mapping; dan
- semantic token mapping.

### Component

- active navigation dan breadcrumbs;
- account menu dan logout;
- responsive Sheet serta focus restoration;
- URL search/filter/pagination;
- collection desktop/mobile representations;
- agent add/delete/duplicate/reorder;
- keyboard reorder alternative;
- dirty state dan before-leave warning;
- validation error summary;
- optimistic conflict recovery;
- async pending and retry states;
- mutation unknown state;
- confirmation dialogs; dan
- status labels yang tidak hanya mengandalkan warna.

### Integration

- seluruh query tetap tenant-scoped;
- multi-agent aggregation tidak memakai agent pertama sebagai proxy;
- cursor pagination stabil bersama filter;
- action result tidak membocorkan secret atau tenant detail;
- publish blocker deep-link sesuai sumber masalah;
- knowledge polling berhenti pada terminal state; dan
- logout mengakhiri session management.

### End-to-end

Playwright menjalankan dua journey utama pada desktop dan mobile:

1. Platform Admin login, mencari/membuat instansi, mengundang admin, mengubah status, memeriksa health, dan logout.
2. Admin Instansi login, melihat dashboard adaptif, mengelola beberapa agent, mengedit/reorder draft, menambah knowledge, mengelola MCP, menjalankan sandbox, publish, membandingkan versi, rollback, memfilter audit, dan logout.

Portal warga `/` tetap menjadi regression journey terpisah.

### Visual regression

Screenshot fixture stabil dibuat untuk:

- management shell desktop/mobile;
- onboarding dan operational dashboard;
- agent collection dan builder;
- knowledge collection/detail;
- MCP collection/detail;
- sandbox result/traces;
- publication/version diff;
- audit collection/filter; dan
- Platform Admin institution/health.

Screenshot memeriksa penerapan kontrak `atlassian.design.md`, bukan pixel-clone Atlassian. Data dinamis seperti waktu, UUID, dan latency dinormalisasi atau dimask.

### Accessibility gate

- axe tidak memiliki pelanggaran serious atau critical;
- journey inti dapat dijalankan dengan keyboard;
- focus order, focus restoration, dan error focus diverifikasi;
- tidak ada horizontal page overflow pada viewport target; dan
- heading, landmark, label, serta status semantics diverifikasi.

### Verification gate

Setiap slice menjalankan focused tests, kemudian sebelum dianggap selesai menjalankan:

1. typecheck;
2. lint;
3. unit/component tests;
4. integration tests yang relevan;
5. desktop/mobile E2E;
6. visual regression;
7. production build; dan
8. portal warga regression.

## Urutan Implementasi Konseptual

### Fase 1 — Fondasi dan shell

Semantic tokens, management variants, content frame, shell, active navigation, breadcrumbs, account/logout, responsive Sheet, shared page states, toolbar, pagination, dan visual/accessibility harness.

### Fase 2 — Ringkasan dan agent

Adaptive overview, multi-agent aggregation, agent collection, agent builder restructuring, full item lifecycle controls, dirty state, sticky save, conflict recovery, dan responsive builder.

### Fase 3 — Operasi workspace

Knowledge, MCP, sandbox, versions, dan audit dimigrasikan ke collection/detail/builder patterns dengan search, filter, pagination, responsive parity, dan honest error states.

### Fase 4 — Platform Admin

Institution collection/detail dan global health dimigrasikan di atas fondasi yang sudah stabil tanpa membuka tenant configuration.

### Fase 5 — Hardening dan acceptance

Cross-route polish, visual regression baseline, accessibility audit, desktop/mobile E2E, performance check, citizen regression, dan dokumentasi operasional.

## Kriteria Penerimaan

Fase dinyatakan selesai apabila:

1. seluruh route manajemen memakai shell, tokens, dan page patterns yang konsisten;
2. `atlassian.design.md` diterapkan sebagai semantic token dan component-role contract;
3. route aktif, breadcrumbs, account menu, dan logout tersedia serta aksesibel;
4. Ringkasan beradaptasi antara onboarding dan operational mode berdasarkan data server;
5. Ringkasan dan pemilih lintas halaman mendukung multi-agent secara konsisten;
6. collection utama memiliki search/filter dan cursor pagination sesuai skala data;
7. agent builder mendukung add, delete, duplicate, dan reorder skill, field, serta scenario;
8. agent builder memiliki dirty state, sticky save, error summary, before-leave warning, dan conflict recovery;
9. knowledge dan MCP UI tetap dapat digunakan saat item berjumlah puluhan;
10. sandbox menyajikan hasil dan trace dengan hierarchy yang jelas tanpa menyembunyikan kegagalan;
11. publish blocker memiliki penyebab dan recovery deep-link;
12. audit filter tersimpan di URL dan pagination mempertahankan filter;
13. status async, failed, blocked, unavailable, dan unknown berbeda secara semantik;
14. seluruh fungsi tersedia pada mobile tanpa horizontal page overflow;
15. journey inti dapat digunakan dengan keyboard dan axe tidak menemukan pelanggaran serious/critical;
16. visual regression mencakup layar representatif desktop dan mobile;
17. Platform Admin tetap tidak dapat melihat tenant configuration atau sensitive detail;
18. route, service, action, tenancy, optimistic locking, publication, dan integration boundaries yang ada tetap dipertahankan;
19. portal warga `/` tidak mengalami regresi; dan
20. seluruh verification gate lulus.

## Risiko dan Mitigasi

| Risiko | Mitigasi |
| --- | --- |
| Perubahan CSS management memengaruhi portal warga | Semua token/reset tetap scoped ke management theme dan portal regression dijalankan setiap fase |
| Builder menjadi terlalu besar | Pecah per section dan sub-editor dengan interface form yang jelas; mobile memakai accordion |
| View-model memindahkan business rule ke UI | View-model hanya melakukan projection/agregasi; policy tetap di domain service |
| Search/filter menambah query yang tidak terindeks | Gunakan field dan ordering yang jelas, cursor pagination, lalu verifikasi query plan pada data representatif |
| Visual snapshots rapuh | Gunakan fixture deterministik dan mask waktu, UUID, latency, serta output eksternal |
| Multi-agent merusak asumsi agent pertama | Tambahkan aggregation tests dan selected-agent URL contract sebelum migrasi halaman |
| Full mobile parity membuat editor padat | Section accordion, sticky action, keyboard reorder controls, dan progressive disclosure tanpa menghilangkan fungsi |

## Batas Perubahan

Implementasi boleh menambah atau mengubah komponen UI, scoped CSS/tokens, view-model/query adapter, typed action result, dan query pagination. Perubahan schema/domain hanya dilakukan bila kontrak UI tidak dapat dipenuhi oleh model yang sudah ada dan harus dibahas sebagai desain terpisah sebelum diterapkan.
