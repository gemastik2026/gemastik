# Remove Management Sandbox Design

**Tanggal:** 2026-08-06  
**Status:** Disetujui pengguna untuk implementasi

## Tujuan

Menghapus fitur Sandbox management secara end-to-end dari Platform web. Penghapusan mencakup permukaan navigasi dan route, server action, runtime/orchestrator, UI pendukung, konfigurasi Skenario pada editor Agent, readiness dan publication gate, kontrak database, grant, generated types, fixture, dan tes.

Data historis pada `sandbox_runs` dan `agent_test_scenarios` ikut dihapus melalui migration clean cut yang dijalankan dalam urutan aman terhadap foreign key.

## Batasan dan non-goal

- Item `Sandbox` pada navigasi workspace tidak boleh lagi dirender.
- `/workspace/[institutionSlug]/sandbox` tidak lagi menjadi route aplikasi.
- Agent editor tidak lagi membuat, memuat, menyimpan, atau menampilkan Skenario.
- Ringkasan workspace tidak lagi memuat readiness Skenario atau mengarahkan pengguna ke Sandbox.
- Publication transaction tidak lagi menolak publikasi karena Skenario wajib belum lulus.
- Tabel dan kontrak `sandbox_runs` serta `agent_test_scenarios` dihapus dari schema aktif, grant, generated database types, dan test contract.
- Istilah `sandbox` yang tidak merepresentasikan fitur ini tetap dipertahankan, termasuk CSP sandbox pada preview dokumen dan isolasi Creator shell/evaluator yang berbeda.
- Migration historis tidak ditulis ulang; migration baru menjadi sumber perubahan schema aktif dan menjaga audit trail database.

## Desain

### Presentation dan routing

`AdminShell` hanya mempertahankan Ringkasan, Skills, Knowledge, Integrasi MCP, dan Audit untuk workspace. Import icon dan route Sandbox dihapus. Label breadcrumb `sandbox` juga dihapus sehingga route lama tidak memiliki label management yang tersisa.

Folder route Sandbox dan server actions dihapus bersama komponen `components/sandbox` serta modul `lib/sandbox`.

### Agent editor dan workspace overview

Kontrak `AgentDraft` tidak lagi memiliki properti `scenarios`. `ScenariosSection`, operasi draft yang hanya melayani Skenario, fixture Skenario, dan serialisasi/load/save Skenario dihapus. Payload penyimpanan Agent hanya memuat identitas, skill, knowledge scope, dan konfigurasi lain yang masih aktif.

`getWorkspaceOverview` tidak lagi melakukan query `agent_test_scenarios` atau join `sandbox_runs`. `WorkspaceOverviewViewModel` tidak lagi menghitung `requiredScenariosReady`; progress dan blocker hanya merepresentasikan agent/skill, knowledge, dan MCP. Fungsi readiness Skenario yang menjadi dead code dihapus.

### Publication dan runtime

RPC atau server-side publication workflow yang hanya memvalidasi required scenario dan sandbox result dibersihkan dari guard tersebut tanpa mengubah validasi lain. Import, type, persistence port, audit shape, dan environment key khusus management Sandbox ikut dihapus bila tidak digunakan oleh fitur lain.

Tidak ada replacement runtime. Permintaan ke URL lama akan mengikuti perilaku not-found standar Next.js karena route dihapus; tidak ada redirect yang menyamarkan fitur yang sudah tidak tersedia.

### Database

Migration baru melakukan clean cut:

1. Menghapus constraint foreign key `agent_test_scenarios.last_run_id` yang merujuk ke `sandbox_runs` bila diperlukan oleh urutan drop.
2. Menghapus `sandbox_runs` lalu `agent_test_scenarios` beserta index, policy, trigger, dan constraint yang hanya terkait keduanya.
3. Menghapus grant `authenticated` untuk kedua tabel.

Generated `database.types.ts` diselaraskan dengan schema aktif. Migration lama yang pernah membuat atau mengubah object tersebut tetap dipertahankan sebagai sejarah migrasi; object aktif dihilangkan oleh migration clean cut.

### Error handling dan data safety

Migration bersifat transaksional dan eksplisit menghapus data historis dua tabel. Kegagalan dependency schema harus menghentikan migration, bukan meninggalkan sebagian object. Aplikasi tidak mengakses tabel setelah cutover sehingga tidak ada fallback terhadap data historis yang sudah dihapus.

## Verifikasi

- Tes komponen memastikan navigasi workspace tidak memiliki link atau label Sandbox.
- Tes Agent editor/schema memastikan kontrak draft dan payload tidak lagi memiliki Skenario.
- Tes overview memastikan jumlah prerequisite dan blocker tidak lagi bergantung pada hasil Sandbox.
- Tes schema contract memastikan tabel/index/grant Sandbox tidak termasuk schema aktif.
- Search terarah pada source aktif memastikan tidak ada import, route, query, atau runtime management Sandbox yang tersisa; istilah sandbox yang tidak terkait dicatat dan dipertahankan.
- Jalankan test suite platform-web, lint, typecheck, dan build yang tersedia dari worktree.
