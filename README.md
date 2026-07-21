# Gov-Agent

> **Dari cerita warga menjadi layanan publik yang dapat ditindaklanjuti, tanpa mengambil alih sistem milik instansi.**

Gov-Agent adalah platform layanan publik berbasis AI yang menyediakan satu pintu percakapan bagi warga dan ruang pengelolaan agent bagi instansi pemerintah.

Warga cukup menjelaskan kebutuhan dengan bahasa sehari-hari. Gov-Agent membantu mengenali layanan yang sesuai, mengumpulkan informasi yang diperlukan, meminta konfirmasi, lalu meneruskan tindakan ke sistem resmi instansi.

Setiap instansi tetap mengendalikan:

- sistem dan aplikasi internal;
- data dan dokumen layanan;
- aturan bisnis dan SOP;
- kewenangan petugas; serta
- keputusan administratif.

Integrasi antara platform dan sistem instansi menggunakan **MCP Adapter**. Adapter ini menjadi satu-satunya jalur resmi bagi agent untuk membaca data operasional atau menjalankan tindakan pada sistem instansi. Agent tidak mengakses database atau aplikasi internal secara langsung.

Jawaban mengenai prosedur, persyaratan, regulasi, dan informasi layanan menggunakan **Retrieval-Augmented Generation (RAG)** dengan sumber resmi yang disetujui instansi. Agent tidak boleh mengandalkan pengetahuan bawaan model untuk menyatakan informasi prosedural sebagai fakta resmi.

> **Fokus MVP:** layanan PPID Kabupaten Bojonegoro untuk permohonan informasi publik, keberatan informasi, dan pelacakan status.

---

## Ringkasan Produk

| Aspek | Deskripsi |
| --- | --- |
| **Pengguna utama** | Warga, admin agent instansi, pengelola platform, petugas layanan, dan pengambil keputusan |
| **Masalah utama** | Kanal layanan tersebar, formulir sulit dipahami, sistem antarinstansi berbeda, dan status tidak transparan |
| **Solusi** | Satu pengalaman percakapan yang mengarahkan warga ke agent instansi, menjawab berdasarkan knowledge resmi melalui RAG, dan menjalankan proses melalui MCP Adapter |
| **Nilai untuk warga** | Tidak perlu mengetahui nama instansi, istilah birokrasi, atau aplikasi internal yang digunakan |
| **Nilai untuk instansi** | Tetap menggunakan sistem yang sudah ada dan dapat mengelola agent tanpa menyerahkan kendali data kepada platform |
| **Peran platform** | Menyediakan portal, pengelolaan agent, routing, RAG, consent, kebijakan, publikasi, dan monitoring |
| **Peran instansi** | Mengelola agent, skill, sumber knowledge resmi, MCP Adapter, proses operasional, petugas, dan keputusan layanan |
| **Peran AI** | Memahami kebutuhan, mengumpulkan data, menjelaskan prosedur berdasarkan sumber resmi, merangkum konteks, dan menjalankan kemampuan yang diizinkan |
| **Batas AI** | Tidak mengambil keputusan administratif final dan tidak melewati aturan yang diterapkan instansi |

## Masalah yang Ingin Diselesaikan

Layanan publik biasanya disusun berdasarkan struktur organisasi dan aplikasi internal. Warga datang dengan kebutuhan dalam bahasa sehari-hari.

Seorang warga dapat berkata:

> “Saya ingin mengetahui anggaran perbaikan jalan di desa saya.”

Warga tersebut belum tentu mengetahui bahwa kebutuhannya dapat diproses melalui PPID, data apa yang perlu disiapkan, atau instansi mana yang bertanggung jawab.

Di sisi lain, instansi mungkin sudah memiliki aplikasi, database, SOP, dan mekanisme kerja yang tidak perlu diganti oleh platform baru.

Gov-Agent menjembatani dua sisi tersebut:

1. warga memperoleh satu pengalaman layanan yang sederhana; dan
2. instansi tetap menjalankan proses melalui sistem resmi yang sudah dimiliki.

| Masalah | Dampak | Respons Gov-Agent |
| --- | --- | --- |
| Kanal layanan tersebar | Warga tidak mengetahui layanan atau instansi yang tepat | Gov-Agent memahami kebutuhan dan memilih agent instansi yang sesuai |
| Istilah birokrasi sulit dipahami | Warga kesulitan memilih proses | Agent menjelaskan layanan dengan bahasa sederhana |
| Formulir panjang | Data sering tidak lengkap | Skill mengumpulkan data secara bertahap melalui percakapan |
| SOP dan informasi tersebar | Jawaban mudah tidak konsisten atau kedaluwarsa | RAG mengambil konteks dari sumber resmi yang dikonfigurasi instansi |
| Sistem instansi berbeda | Integrasi membutuhkan pembangunan khusus | MCP Adapter menyediakan pola integrasi yang konsisten |
| Kekhawatiran sentralisasi data | Instansi enggan bergabung | Data dan transaksi utama tetap berada di instansi |
| Permintaan tidak terstruktur | Petugas harus membaca ulang percakapan | Agent menghasilkan ringkasan dan data terstruktur |
| Status tidak jelas | Warga harus menghubungi petugas berulang kali | Status diambil dari sistem instansi dan dijelaskan dalam bahasa warga |
| Konteks hilang saat eskalasi | Warga harus mengulang cerita | Konteks yang relevan diteruskan melalui handoff terstruktur |

## Keputusan Produk yang Dikunci

Keputusan berikut menjadi batas utama implementasi. Detail teknologi di dalam setiap komponen tetap dapat disesuaikan.

### 1. Satu pengalaman di depan, beberapa agent di belakang

Warga berinteraksi dengan satu identitas utama, yaitu **Gov-Agent**. Di belakangnya terdapat agent yang dikelola masing-masing instansi.

Gov-Agent utama berperan sebagai concierge. Agent instansi menangani layanan dan kewenangan yang menjadi tanggung jawab instansinya.

### 2. Agent dipisahkan berdasarkan batas organisasi dan kewenangan

Secara default:

- satu instansi memiliki satu agent utama; dan
- satu proses layanan direpresentasikan sebagai satu skill di dalam agent tersebut.

Agent baru diperlukan apabila terdapat perbedaan besar dalam pemilik layanan, akses data, kebijakan, tingkat risiko, atau MCP Adapter yang digunakan.

### 3. Konteks tidak dibagikan secara penuh

Agent instansi tidak otomatis menerima seluruh riwayat percakapan warga. Gov-Agent hanya meneruskan konteks yang relevan, seperti:

- kebutuhan yang telah dipahami;
- data yang telah dikonfirmasi;
- ringkasan percakapan;
- tujuan handoff; dan
- persetujuan warga untuk membagikan data.

Kasus dari instansi berbeda tetap dipisahkan meskipun berasal dari warga dan percakapan yang sama.

### 4. MCP Adapter adalah jalur integrasi resmi

Semua komunikasi antara agent dan sistem instansi dilakukan melalui MCP Adapter.

MCP Adapter dapat menghubungkan agent dengan API, aplikasi lama, repository dokumen, sistem ticketing, atau proses internal lain. Cara adapter terhubung ke sistem internal dapat berbeda untuk setiap instansi, tetapi kontrak dari platform ke instansi tetap menggunakan MCP.

### 5. RAG adalah mekanisme grounding knowledge resmi

Jawaban mengenai SOP, persyaratan, regulasi, FAQ, dan penjelasan layanan harus menggunakan RAG dengan sumber yang disetujui instansi. Ruang pencarian knowledge dibatasi berdasarkan instansi, agent, dan skill agar dokumen dari instansi lain tidak tercampur.

Sumber knowledge dapat ditambahkan melalui workspace atau disinkronkan dari lingkungan instansi melalui MCP Adapter. Cara penyimpanan dan pemrosesan indeks dapat disesuaikan. Untuk MVP, sumber cukup memiliki isi atau lokasi dokumen, judul atau label, ruang lingkup agent atau skill, dan referensi yang dapat digunakan dalam jawaban.

Apabila tidak ditemukan sumber yang relevan atau hasil retrieval tidak memadai, agent harus menjelaskan keterbatasannya, meminta klarifikasi, atau melakukan handoff kepada petugas. Agent tidak boleh mengarang prosedur untuk melengkapi jawaban.

### 6. Sistem instansi adalah sumber kebenaran

Nomor permohonan, status resmi, dokumen hasil, dan keputusan layanan berasal dari sistem instansi.

Platform dapat menyimpan sesi percakapan, konfigurasi agent, consent, ringkasan handoff, indeks knowledge terisolasi, dan metadata audit yang diperlukan, tetapi tidak menjadi sumber kebenaran administratif secara default.

### 7. Konfirmasi dilakukan sebelum tindakan resmi

Tindakan yang membuat atau mengubah transaksi harus didahului ringkasan dan konfirmasi warga.

Contoh tindakan tersebut meliputi:

- mengirim permohonan;
- mengunggah dokumen;
- mengubah data;
- membatalkan proses; atau
- meneruskan data ke instansi lain.

### 8. Keputusan administratif tetap pada manusia

AI membantu proses, tetapi keputusan yang menentukan hak, penolakan, persetujuan, atau hasil administratif tetap dilakukan oleh petugas berwenang.

## Model Agent

### Gov-Agent Concierge

Gov-Agent Concierge menjadi pintu masuk utama warga.

Tanggung jawabnya:

- memahami kebutuhan awal;
- meminta klarifikasi ketika kebutuhan belum jelas;
- mencari agent instansi yang sesuai;
- menjelaskan perpindahan layanan kepada warga;
- meminta persetujuan sebelum membagikan konteks; dan
- menjaga pengalaman lintas-instansi tetap konsisten.

Concierge tidak memiliki akses langsung ke tindakan administratif berisiko tinggi.

### Agent Instansi

Agent instansi dimiliki dan dikelola oleh instansi terkait, misalnya:

- PPID Agent;
- Disdukcapil Agent;
- DPMPTSP Agent; atau
- Dinas Sosial Agent.

Agent instansi memiliki:

- identitas dan deskripsi layanan;
- daftar skill;
- sumber knowledge resmi dan ruang lingkup RAG;
- data yang perlu dikumpulkan;
- aturan konfirmasi;
- kemampuan MCP yang diperbolehkan;
- bahasa status;
- fallback; dan
- jalur eskalasi kepada petugas.

### Skill

Skill merepresentasikan satu proses layanan yang jelas di dalam sebuah agent.

Contoh skill PPID:

- Permohonan Informasi Publik;
- Keberatan Informasi;
- Pelacakan Status; dan
- Penjelasan Persyaratan.

Setiap skill minimal mendefinisikan:

- tujuan layanan;
- contoh kebutuhan warga;
- informasi yang harus dikumpulkan;
- aturan validasi;
- sumber dan ruang lingkup knowledge yang digunakan melalui RAG;
- tindakan yang tersedia;
- kondisi konfirmasi;
- output yang ditampilkan; dan
- kondisi handoff kepada petugas.

## Model Konteks

Konteks dibagi agar percakapan tetap natural tanpa membuka data secara berlebihan.

### Session Context

Konteks sementara untuk menjaga percakapan berjalan, seperti bahasa, kebutuhan aktif, agent yang sedang menangani, dan langkah terakhir yang dikonfirmasi.

### Citizen Context

Informasi warga yang dapat digunakan kembali hanya jika memiliki dasar akses dan persetujuan yang sesuai. Agent hanya menerima field yang dibutuhkan oleh layanan aktif.

### Case Context

Konteks untuk satu pengurusan, termasuk data yang dikonfirmasi, status, dokumen, timeline, dan komunikasi terkait kasus tersebut.

### Institution Context

Konteks khusus agent instansi, seperti SOP, knowledge yang dikonfigurasi, ruang lingkup RAG, skill, aturan validasi, kemampuan MCP, dan kebijakan eskalasi.

### Context Handoff

Ketika percakapan berpindah agent, sistem mengirim paket konteks minimum yang berisi:

- ringkasan kebutuhan;
- field yang relevan;
- data yang telah dikonfirmasi;
- agent dan skill tujuan;
- referensi kasus apabila sudah ada; dan
- bukti consent yang diperlukan.

Seluruh transcript tidak menjadi payload handoff secara default.

## Model Platform Federatif

Gov-Agent membagi tanggung jawab menjadi dua bagian.

### Platform Bersama

Platform bersama menyediakan:

- portal warga;
- Gov-Agent Concierge;
- routing layanan;
- katalog dan pengelolaan agent;
- workspace instansi;
- pengelolaan koneksi MCP;
- pengelolaan sumber knowledge dan RAG;
- identitas dan hak akses;
- consent dan kebijakan tindakan;
- pengujian dan publikasi agent;
- monitoring; dan
- metadata audit.

Platform mengetahui agent dan layanan apa yang tersedia, tetapi tidak otomatis memiliki akses ke seluruh data operasional instansi.

### Lingkungan Instansi

Lingkungan instansi mencakup:

- MCP Adapter;
- sumber knowledge resmi;
- sistem atau aplikasi layanan;
- database dan dokumen;
- aturan bisnis;
- identitas petugas;
- log operasional; dan
- petugas berwenang.

Instansi menentukan kemampuan apa yang dapat digunakan agent dan data apa yang boleh dikembalikan.

## Arsitektur Konseptual

```mermaid
flowchart TB
    W[Warga] --> P[Portal Gov-Agent]
    P --> C[Gov-Agent Concierge]
    C --> R[Routing Agent]
    R --> A1[Agent Instansi A]
    R --> A2[Agent Instansi B]

    A1 --> K1[RAG Knowledge Instansi A]
    A2 --> K2[RAG Knowledge Instansi B]
    A1 --> M1[MCP Adapter Instansi A]
    A2 --> M2[MCP Adapter Instansi B]

    K1 --> D1[Sumber Resmi Instansi A]
    K2 --> D2[Sumber Resmi Instansi B]
    M1 --> S1[Sistem Resmi Instansi A]
    M2 --> S2[Sistem Resmi Instansi B]

    S1 <--> O1[Petugas Instansi A]
    S2 <--> O2[Petugas Instansi B]

    AM[Agent Management Workspace] --> A1
    AM --> A2
    AM --> K1
    AM --> K2
    GOV[Policy, Consent, dan Audit] --> C
    GOV --> A1
    GOV --> A2
```

Diagram ini menunjukkan batas tanggung jawab, bukan struktur deployment yang wajib. Komponen dapat diimplementasikan sebagai layanan terpisah atau digabungkan selama isolasi instansi, kewenangan, dan alur audit tetap terjaga.

## RAG dan Knowledge Resmi

RAG menjadi mekanisme utama untuk memberikan jawaban yang didasarkan pada dokumen resmi instansi. RAG digunakan untuk informasi yang bersifat pengetahuan, seperti SOP, persyaratan, regulasi, FAQ, definisi status, jadwal, dan panduan pengisian.

RAG tidak digunakan sebagai sumber kebenaran untuk status kasus yang sedang berjalan, data pribadi terbaru, hasil transaksi, atau keputusan administratif. Informasi tersebut harus diambil dari sistem instansi melalui MCP Adapter.

### Pengelolaan Sumber

Admin instansi dapat menambahkan, memperbarui, dan menghapus sumber knowledge. Untuk MVP, setiap sumber cukup memiliki:

- isi dokumen atau lokasi yang dapat diakses;
- judul atau label;
- cakupan agent atau skill; dan
- referensi sumber yang dapat ditampilkan kepada pengguna.

Sumber yang terhubung ke agent atau skill aktif dapat digunakan dalam retrieval. Perubahan dokumen harus dapat diproses ulang tanpa mengubah definisi skill secara manual.

### Perilaku Retrieval dan Jawaban

Saat menjawab pertanyaan prosedural, agent harus:

1. menentukan agent dan skill yang sedang aktif;
2. mencari konteks hanya pada knowledge yang diizinkan untuk ruang lingkup tersebut;
3. menyusun jawaban berdasarkan potongan sumber yang relevan;
4. menyertakan nama atau referensi sumber ketika bermanfaat bagi warga; dan
5. menyimpan referensi sumber yang digunakan untuk audit.

Apabila hasil retrieval tidak cukup atau saling bertentangan, agent tidak boleh menyatakan jawaban sebagai fakta resmi. Sistem harus meminta klarifikasi, menyampaikan bahwa informasi belum dapat diverifikasi, atau meneruskan pertanyaan kepada petugas.

### Batas Implementasi

README ini tidak mengunci model embedding, vector store, strategi pemotongan dokumen, atau pola deployment RAG. Implementasi dapat disesuaikan selama memenuhi isolasi antarinstansi, keterlacakan jawaban, pemrosesan ulang sumber, dan fallback ketika grounding tidak memadai.

## MCP Adapter

MCP Adapter adalah komponen integrasi yang dimiliki atau dikendalikan instansi.

Adapter bertanggung jawab untuk:

- menyediakan data operasional dan tindakan yang telah disetujui;
- menyediakan atau menyinkronkan sumber knowledge resmi ketika dibutuhkan oleh pipeline RAG;
- memvalidasi input dari agent;
- melakukan autentikasi dan otorisasi;
- menerapkan aturan bisnis instansi;
- meneruskan permintaan ke sistem internal;
- mengembalikan hasil yang aman dan relevan; serta
- mencatat akses dan transaksi pada sistem instansi.

Contoh kemampuan yang dapat disediakan adapter PPID:

- menyinkronkan dokumen resmi PPID;
- memvalidasi draft permohonan;
- membuat permohonan resmi;
- mengambil status permohonan;
- mengirim data tambahan; dan
- mengajukan keberatan.

Agent hanya dapat menggunakan kemampuan yang telah didaftarkan dan diizinkan untuk agent tersebut. Untuk pertanyaan prosedural, agent menggunakan RAG; untuk data langsung dan tindakan, agent menggunakan MCP Adapter.

Platform tidak menentukan bagaimana adapter mengakses sistem internal. Instansi dapat menggunakan API yang sudah tersedia, service layer baru, atau mekanisme lain yang aman. Yang harus konsisten adalah perilaku dan kontrak kemampuan yang terlihat oleh agent.

## Tingkat Tindakan dan Kontrol

| Tingkat | Contoh | Kontrol minimum |
| --- | --- | --- |
| **Informasi publik** | SOP, persyaratan, jadwal layanan | Sumber resmi dan pencatatan dasar |
| **Data pribadi** | Status atau dokumen milik warga | Autentikasi, otorisasi, dan audit akses |
| **Transaksi** | Mengirim permohonan atau dokumen | Ringkasan, konfirmasi, validasi adapter, dan audit |
| **Keputusan sensitif** | Menolak, menyetujui, atau mengubah hak | Wajib dilakukan atau disetujui petugas berwenang |

Kebijakan tindakan dikelola pada konfigurasi agent, tetapi MCP Adapter tetap melakukan validasi akhir sebelum tindakan dijalankan.

## Pengelolaan dan Pembagian Kewenangan

| Aktivitas | Pengelola Platform | Admin Instansi | Pemilik MCP Adapter | Petugas |
| --- | :---: | :---: | :---: | :---: |
| Menyediakan portal warga | Ya | — | — | — |
| Membuat workspace instansi | Ya | Mengajukan | — | — |
| Membuat dan mengelola agent | Menyediakan fasilitas | Ya | Memberi daftar kemampuan | — |
| Menyetujui publikasi agent | Ya | Mengajukan | Memastikan adapter siap | — |
| Menentukan skill dan knowledge | Menetapkan standar RAG | Ya | Menyediakan atau menyinkronkan sumber | Memberi masukan |
| Menentukan kemampuan yang dapat digunakan | Menetapkan batas minimum | Memilih sesuai layanan | Ya | — |
| Mengoperasikan MCP Adapter | Tidak | Tidak harus | Ya | — |
| Menyimpan data layanan utama | Tidak secara default | Tidak secara default | Melalui sistem instansi | — |
| Memproses dan memutuskan kasus | Tidak | Sesuai mandat | Menjalankan aturan sistem | Ya |
| Menonaktifkan agent | Ya | Agent miliknya | — | — |
| Menonaktifkan integrasi | Dari platform | Meminta | Ya | — |
| Melihat audit | Metadata terbatas | Instansinya | Log integrasi sendiri | Aktivitas yang relevan |

> **Hak mengelola platform tidak sama dengan hak mengakses data atau memutuskan layanan.**

## Pengalaman Produk Utama

Gov-Agent terdiri dari empat pengalaman utama.

### 1. Portal Warga

Tempat warga menyampaikan kebutuhan, melanjutkan pengurusan, melihat status, membaca pesan petugas, dan melakukan tindakan berikutnya.

### 2. Percakapan Layanan

Gov-Agent Concierge dan agent instansi membantu warga memahami layanan, mengisi data, memeriksa ringkasan, dan menjalankan tindakan yang telah dikonfirmasi.

### 3. Case View

Tampilan kasus yang menyatukan informasi penting bagi warga:

- nomor referensi resmi;
- instansi yang menangani;
- status dan penjelasannya;
- timeline;
- dokumen;
- pesan atau permintaan tambahan; dan
- tindakan berikutnya.

Data resmi pada Case View diambil melalui MCP Adapter.

### 4. Agent Management Workspace

Tempat admin instansi mengelola agent tanpa harus mengubah aplikasi operasional yang digunakan petugas.

Workspace mencakup:

- identitas dan pemilik agent;
- deskripsi layanan;
- intent dan contoh ucapan;
- skill dan field percakapan;
- sumber knowledge dan ruang lingkup RAG;
- koneksi MCP;
- kemampuan yang diizinkan;
- aturan konfirmasi;
- bahasa status;
- handoff dan fallback;
- skenario pengujian;
- publikasi; dan
- riwayat versi.

Konfigurasi menggunakan form terstruktur. Prompt bebas dapat digunakan sebagai bagian terbatas dari konfigurasi, tetapi tidak menjadi satu-satunya definisi perilaku agent.

## Alur Utama MVP

Skenario utama MVP adalah warga yang mengajukan permohonan informasi publik.

```mermaid
flowchart LR
    A[Warga menjelaskan kebutuhan] --> B[Concierge memahami intent]
    B --> C{Sudah jelas?}
    C -- Belum --> D[Klarifikasi]
    D --> B
    C -- Ya --> E[Handoff ke PPID Agent]
    E --> F[Ambil SOP dan persyaratan melalui RAG]
    F --> G[PPID Agent menjelaskan layanan dan sumber]
    G --> H[Kumpulkan data bertahap]
    H --> I[Validasi melalui MCP Adapter]
    I --> J[Tampilkan ringkasan]
    J --> K{Warga mengonfirmasi?}
    K -- Revisi --> H
    K -- Ya --> L[Kirim melalui MCP Adapter]
    L --> M[Sistem PPID membuat permohonan]
    M --> N[Tampilkan nomor dan status]
    N --> O[Petugas memproses pada sistem PPID]
```

Titik transisi utama adalah konfirmasi warga:

> **“Data ini sudah benar. Ajukan permohonan.”**

Sebelum konfirmasi, data masih berupa draft. Setelah konfirmasi, PPID Agent meminta MCP Adapter menjalankan tindakan resmi. Adapter dan sistem PPID tetap dapat menolak tindakan apabila data, identitas, kewenangan, atau aturan bisnis belum terpenuhi.

## Alur Lintas Instansi

Satu percakapan dapat menghasilkan lebih dari satu kasus.

Contoh kebutuhan:

> “Jalan desa saya rusak dan saya ingin mengetahui anggaran perbaikannya.”

Gov-Agent dapat mengidentifikasi:

- laporan kerusakan jalan kepada instansi teknis; dan
- permohonan informasi anggaran kepada PPID.

Sistem harus:

1. menjelaskan bahwa terdapat dua proses berbeda;
2. meminta persetujuan warga;
3. membuat konteks kasus yang terpisah;
4. meneruskan data yang relevan ke masing-masing agent; dan
5. mempertahankan status setiap kasus secara independen.

## Kapabilitas Inti

### Lapisan Warga

| Kapabilitas | Fungsi |
| --- | --- |
| **Portal Percakapan** | Pintu masuk layanan lintas-instansi |
| **Intent Routing** | Memahami kebutuhan dan memilih agent yang sesuai |
| **Conversational Form** | Mengumpulkan field layanan secara bertahap |
| **RAG-Grounded Answering** | Menjawab berdasarkan retrieval dari sumber resmi instansi dan menampilkan referensi yang relevan |
| **Review and Consent** | Memeriksa ringkasan sebelum tindakan resmi |
| **Case View** | Menampilkan status dan hasil dari sistem instansi |
| **Warm Handoff** | Beralih agent atau petugas tanpa mengulang cerita |

### Lapisan Platform

| Kapabilitas | Fungsi |
| --- | --- |
| **Agent Registry** | Menyimpan daftar agent, pemilik, layanan, versi, dan status publikasi |
| **Agent Builder** | Mengelola konfigurasi agent dan skill melalui form terstruktur |
| **RAG Knowledge Management** | Mengelola sumber, ruang lingkup, pemrosesan indeks, retrieval, dan referensi jawaban |
| **MCP Integration Registry** | Mengelola koneksi, kemampuan, status, dan kepemilikan MCP Adapter |
| **Policy and Consent** | Membatasi tindakan serta mencatat persetujuan |
| **Identity and Access** | Mengisolasi workspace dan hak akses pengguna |
| **Publication Workflow** | Menguji, meninjau, memublikasikan, dan mengembalikan versi agent |
| **Monitoring and Audit** | Memantau kesehatan agent dan integrasi melalui metadata yang proporsional |

### Lapisan Instansi

| Kapabilitas | Fungsi |
| --- | --- |
| **MCP Adapter** | Menjadi gerbang resmi antara agent dan sistem instansi |
| **Knowledge Source** | Menyediakan dan memelihara SOP, FAQ, regulasi, serta dokumen resmi untuk RAG |
| **Business Rules** | Memvalidasi tindakan sebelum dijalankan |
| **Operational System** | Menjadi sumber kebenaran untuk kasus, status, dan hasil |
| **Staff Workflow** | Menjadi tempat petugas memproses dan memutuskan kasus |
| **Operational Audit** | Mencatat akses dan transaksi pada lingkungan instansi |

## Fokus MVP: PPID Kabupaten Bojonegoro

PPID dipilih sebagai proof of concept karena alurnya relatif jelas, data permohonannya dapat distrukturkan, dan layanan ini cocok untuk menguji integrasi dengan sistem resmi tanpa memindahkan kepemilikan data.

### Komponen MVP

- Portal Gov-Agent;
- Gov-Agent Concierge;
- PPID Agent;
- tiga skill utama PPID;
- Agent Management Workspace dasar;
- RAG knowledge PPID dan pengelolaan sumber;
- MCP Adapter PPID;
- knowledge resmi PPID;
- consent dan aturan tindakan;
- Case View untuk warga;
- pengujian dan publikasi agent; serta
- monitoring dasar.

Apabila PPID belum memiliki sistem atau API yang siap, MCP Adapter dapat menggunakan penyimpanan referensi yang terisolasi untuk kebutuhan MVP. Penyimpanan tersebut diperlakukan sebagai bagian dari lingkungan PPID, bukan sebagai database layanan universal milik platform.

### Skill PPID

| Skill | Informasi utama | Knowledge melalui RAG | Kemampuan MCP | Output |
| --- | --- | --- | --- | --- |
| **Permohonan Informasi Publik** | Identitas, kontak, informasi yang diminta, tujuan, dan format hasil | SOP, persyaratan, serta panduan pengisian | Validasi draft dan buat permohonan | Nomor permohonan resmi |
| **Keberatan Informasi** | Nomor permohonan, alasan keberatan, kronologi, dan dokumen pendukung | Ketentuan, alasan keberatan, dan prosedur resmi | Validasi kasus dan kirim keberatan | Nomor keberatan resmi |
| **Pelacakan Status** | Identitas pemohon dan nomor referensi | Penjelasan arti status dan langkah lanjutan | Verifikasi akses dan ambil status terbaru | Status, timeline, dan tindakan berikutnya |

### Bahasa Status untuk Warga

| Status internal | Bahasa untuk warga | Tindakan warga |
| --- | --- | --- |
| **Baru** | Permohonan berhasil dikirim | Tidak ada |
| **Diverifikasi** | Data sedang diperiksa oleh PPID | Tidak ada, kecuali diminta |
| **Butuh Data Tambahan** | PPID membutuhkan informasi tambahan dari Anda | Lengkapi pada kasus yang sama |
| **Diproses** | Informasi sedang disiapkan | Tidak ada |
| **Dialihkan** | Permohonan diteruskan kepada instansi yang berwenang | Pantau pembaruan berikutnya |
| **Selesai** | Jawaban atau dokumen sudah tersedia | Lihat atau unduh hasil |
| **Ditolak dengan alasan** | Permohonan tidak dapat dipenuhi | Baca alasan dan opsi keberatan |

Setiap status harus menjawab:

1. apa yang sedang terjadi;
2. siapa yang sedang bertindak; dan
3. apa yang perlu dilakukan warga.

## Onboarding Instansi

```mermaid
flowchart LR
    A[Verifikasi instansi dan pemilik layanan] --> B[Buat workspace]
    B --> C[Tambahkan knowledge resmi]
    C --> D[Daftarkan MCP Adapter]
    D --> E[Konfigurasi agent dan skill]
    E --> F[Petakan RAG, kemampuan, dan aturan]
    F --> G[Uji skenario]
    G --> H[Ajukan publikasi]
    H --> I{Lulus review?}
    I -- Belum --> E
    I -- Ya --> J[Publikasikan]
    J --> K[Monitoring dan perbaikan versi]
```

Sebelum agent dipublikasikan, minimal harus tersedia:

- pemilik layanan dan penanggung jawab teknis;
- ruang lingkup layanan;
- skill yang didukung;
- sumber knowledge resmi yang dipetakan ke agent atau skill;
- pengujian RAG untuk pertanyaan utama;
- MCP Adapter yang aktif;
- aturan autentikasi dan akses;
- data yang boleh digunakan;
- tindakan yang membutuhkan konfirmasi;
- skenario fallback;
- kontak penanganan insiden; dan
- hasil pengujian utama.

## Tata Kelola AI dan Keamanan Data

### Tanggung Jawab Platform

- mengisolasi workspace antarinstansi;
- membatasi agent pada skill, ruang lingkup RAG, dan kemampuan MCP yang diizinkan;
- mengisolasi indeks dan retrieval knowledge antarinstansi;
- menjaga credential integrasi;
- mencatat consent dan metadata pemanggilan;
- menyediakan penonaktifan agent dan integrasi;
- mengelola versi dan rollback konfigurasi;
- mencatat sumber yang digunakan untuk jawaban penting;
- meminimalkan penyimpanan data sensitif; dan
- menampilkan kegagalan secara jujur kepada pengguna.

### Tanggung Jawab Instansi

- menjaga akurasi sumber knowledge;
- menambahkan, memperbarui, atau menghapus sumber ketika diperlukan;
- memvalidasi setiap permintaan yang masuk melalui MCP Adapter;
- memastikan pengguna dan agent memiliki kewenangan yang sesuai;
- menerapkan aturan bisnis pada sistem sumber;
- menyaring data yang dikembalikan;
- mencatat transaksi operasional;
- menjaga ketersediaan dan keamanan adapter; serta
- menyediakan mekanisme penghentian akses.

### Prinsip Bersama

- **Data minimization** — hanya menggunakan data yang diperlukan.
- **Explicit consent** — tindakan resmi dilakukan setelah konfirmasi yang dapat dipahami.
- **Least privilege** — setiap agent hanya memiliki kemampuan minimum.
- **Grounded by default** — jawaban prosedural menggunakan RAG dan tidak hanya mengandalkan pengetahuan model.
- **Source transparency** — jawaban prosedural menunjukkan sumber yang digunakan ketika tersedia.
- **Human-in-the-loop** — keputusan administratif tetap pada petugas.
- **Auditability** — perubahan agent dan tindakan dapat ditelusuri.
- **Data sovereignty** — instansi mengendalikan data utama dan penggunaannya.

Penggunaan model lokal atau cloud merupakan keputusan implementasi dan kebijakan data. Keduanya tetap harus mengikuti prinsip grounding, pembatasan kemampuan, validasi adapter, audit, dan eskalasi manusia.

## Ketahanan dan Fallback

Kegagalan satu integrasi tidak boleh menghentikan seluruh platform.

| Kondisi | Respons yang Diharapkan |
| --- | --- |
| RAG tidak menemukan sumber yang memadai | Jangan mengarang jawaban; minta klarifikasi atau arahkan kepada petugas |
| Sumber knowledge dihapus atau diganti | Proses ulang indeks agar retrieval hanya menggunakan sumber yang masih dikonfigurasi |
| MCP Adapter tidak tersedia | Beri tahu warga dan tampilkan kanal resmi alternatif |
| Tindakan tidak mendapat respons | Jangan menganggap berhasil; periksa status sebelum mencoba kembali |
| Autentikasi gagal | Minta autentikasi ulang tanpa mengekspos informasi sensitif |
| Data tidak konsisten | Hentikan otomatisasi dan arahkan kepada petugas |
| Kemampuan adapter berubah | Nonaktifkan penggunaan sampai konfigurasi dan pengujian diperbarui |
| Agent meminta tindakan di luar mandat | Tolak tindakan dan catat kejadian |
| Instansi mencabut akses | Hapus atau tandai layanan sebagai tidak tersedia |

## Prinsip Pengalaman Pengguna

1. **Mulai dari cerita warga** — jangan mewajibkan warga mengetahui nama layanan.
2. **Satu langkah utama per tahap** — setiap layar atau pesan memiliki tindakan yang jelas.
3. **Tampilkan instansi yang menangani** — warga mengetahui siapa yang menerima konteksnya.
4. **Tunjukkan dasar jawaban** — informasi prosedural menampilkan sumber resmi yang relevan.
5. **Jelaskan alasan pengumpulan data** — setiap data penting memiliki alasan yang dapat dipahami.
6. **Konfirmasi sebelum bertindak** — jangan menjalankan transaksi hanya berdasarkan percakapan awal.
7. **Jelaskan status** — tampilkan kondisi, aktor, dan langkah berikutnya.
8. **Tidak perlu mengulang cerita** — gunakan handoff terstruktur sesuai izin.
9. **Tunjukkan batas AI** — sampaikan ketidakpastian dan pilihan bantuan petugas.
10. **Jujur terhadap gangguan** — jangan menampilkan berhasil sebelum ada konfirmasi dari sistem instansi.
11. **Aksesibel sejak awal** — sediakan bahasa sederhana dan alternatif selain chat.

## Ukuran Keberhasilan

Jumlah percakapan bukan metrik utama.

### North-star Metric

> **Persentase kebutuhan warga yang mencapai langkah layanan berikutnya dengan benar melalui instansi yang berwenang, tanpa harus mengulang informasi.**

### Metrik Pengalaman Warga

- keberhasilan routing ke agent yang tepat;
- persentase jawaban prosedural yang menggunakan sumber resmi;
- tingkat jawaban yang tidak dapat diberikan karena grounding tidak memadai;
- penyelesaian pengajuan;
- kelengkapan data pada pengajuan pertama;
- frekuensi warga mengulang informasi;
- keberhasilan konfirmasi dan tindakan;
- persentase status yang dapat dilihat tanpa menghubungi petugas;
- keberhasilan warm handoff; dan
- kepuasan warga.

### Metrik Platform dan Integrasi

- waktu onboarding instansi;
- ketersediaan MCP Adapter;
- keberhasilan pemrosesan dan pemrosesan ulang sumber RAG;
- tingkat kegagalan retrieval atau indexing sumber;
- tingkat kegagalan tindakan;
- waktu pemulihan integrasi;
- jumlah agent yang lulus review;
- kelengkapan pemilik dan kebijakan setiap kemampuan;
- jumlah insiden akses lintas-instansi; dan
- keberhasilan rollback konfigurasi.

## Hipotesis yang Perlu Divalidasi

1. Warga lebih nyaman memulai dari cerita daripada memilih instansi.
2. Concierge dapat melakukan routing lintas-instansi secara akurat.
3. RAG dengan sumber resmi meningkatkan konsistensi jawaban prosedural dan kepercayaan warga.
4. Pertanyaan bertahap menghasilkan data lebih lengkap daripada formulir panjang.
5. Ringkasan dan konfirmasi mengurangi kesalahan tindakan.
6. Status dari sistem sumber meningkatkan kepercayaan warga.
7. Instansi lebih bersedia bergabung ketika data tetap mereka kendalikan.
8. Builder terstruktur mempercepat onboarding agent.
9. Pembatasan kemampuan dapat mencegah agent bertindak di luar mandat.
10. Ringkasan dan data terstruktur membantu petugas memahami kasus lebih cepat.
11. Handoff tetap efektif ketika petugas bekerja pada sistem internal yang berbeda.

## Scope MVP

### Termasuk

- Gov-Agent Concierge;
- PPID Agent;
- skill permohonan informasi, keberatan, dan pelacakan status;
- routing dan klarifikasi intent;
- pengumpulan serta validasi data bertahap;
- knowledge resmi PPID yang dikelola dan diambil melalui RAG;
- referensi sumber pada jawaban prosedural;
- context handoff yang terstruktur;
- ringkasan dan konfirmasi sebelum tindakan;
- MCP Adapter PPID;
- kemampuan membuat permohonan dan mengambil status;
- nomor permohonan dari lingkungan PPID;
- Case View untuk warga;
- Agent Management Workspace dasar;
- pengelolaan koneksi MCP;
- pembatasan kemampuan dan consent;
- versioning dan publication workflow;
- monitoring dan audit dasar; serta
- fallback ketika integrasi tidak tersedia.

### Di Luar MVP Awal

- implementasi seluruh OPD sekaligus;
- marketplace agent terbuka;
- workflow visual yang kompleks;
- komunikasi omnichannel penuh;
- analitik prediktif;
- migrasi database instansi;
- penggantian seluruh aplikasi petugas;
- akses database langsung oleh AI;
- transaksi otomatis lintas-instansi tanpa persetujuan; dan
- AI sebagai pengambil keputusan administratif final.

Gov-Agent bukan kanal darurat, tidak menentukan kelayakan medis, tidak menjanjikan hasil layanan, dan tidak menggantikan petugas resmi.

## Kebutuhan Implementasi MVP

Bagian ini menjadi panduan untuk implementasi tanpa mengunci framework atau desain infrastruktur tertentu.

### Portal dan Percakapan

- pengguna dapat memulai percakapan tanpa memilih instansi terlebih dahulu;
- sistem dapat meminta klarifikasi dan menunjukkan agent yang dipilih;
- percakapan mendukung pengumpulan field satu per satu;
- pengguna dapat meninjau dan mengubah ringkasan;
- tindakan resmi hanya dapat dilakukan setelah konfirmasi;
- pengguna dapat melihat status kasus setelah permohonan dibuat.

### Agent dan Skill

- agent memiliki pemilik instansi yang jelas;
- agent hanya dapat mengakses skill dan kemampuan MCP yang ditetapkan;
- skill menyimpan kebutuhan data, aturan validasi, knowledge, output, dan kondisi handoff;
- perubahan konfigurasi menghasilkan versi baru;
- versi agent dapat diuji sebelum dipublikasikan;
- versi aktif dapat dikembalikan ke versi sebelumnya.

### Context dan Isolasi

- percakapan dapat menggunakan beberapa agent tanpa membagikan seluruh transcript;
- setiap handoff memiliki ringkasan, field relevan, tujuan, dan consent;
- kasus lintas-instansi disimpan sebagai referensi yang terpisah;
- admin hanya dapat melihat konfigurasi dan audit instansinya;
- agent tidak dapat menggunakan kemampuan milik instansi lain tanpa izin eksplisit.

### RAG dan Knowledge

- admin instansi dapat menambahkan, memperbarui, dan menghapus sumber knowledge;
- sumber memiliki judul atau label, isi atau lokasi dokumen, ruang lingkup instansi atau skill, dan referensi;
- retrieval hanya menggunakan sumber yang dikonfigurasi untuk agent dan skill aktif;
- jawaban prosedural menyimpan referensi sumber yang digunakan;
- agent menampilkan sumber yang relevan dalam bentuk yang mudah dipahami warga;
- ketika grounding tidak memadai, agent tidak membuat klaim prosedural dan memilih klarifikasi atau handoff;
- perubahan sumber dapat diproses ulang tanpa mewajibkan perubahan kode pada skill; dan
- knowledge dari satu instansi tidak boleh muncul pada agent instansi lain tanpa konfigurasi dan izin eksplisit.

### MCP Integration

- setiap agent instansi terhubung ke satu atau lebih MCP Adapter yang telah didaftarkan;
- daftar kemampuan adapter dapat dipetakan ke skill;
- platform dapat mengetahui apakah adapter tersedia;
- hasil tindakan harus membawa status yang jelas: berhasil, gagal, membutuhkan tindakan tambahan, atau belum dapat dipastikan;
- transaksi yang belum terkonfirmasi tidak boleh ditampilkan sebagai berhasil;
- sistem menyediakan fallback ketika adapter tidak tersedia.

### Audit dan Consent

- sistem mencatat versi agent yang digunakan;
- sistem mencatat agent, skill, dan kemampuan MCP yang dipanggil;
- sistem mencatat consent untuk tindakan penting dan perpindahan data;
- log platform tidak perlu menyimpan seluruh payload sensitif;
- tindakan operasional tetap dicatat oleh sistem instansi.

## Kriteria Penerimaan MVP

MVP dianggap memenuhi fondasi produk apabila:

1. warga dapat memulai dari kalimat bebas dan diarahkan ke PPID Agent;
2. PPID Agent dapat memilih skill yang tepat;
3. pertanyaan mengenai prosedur dan persyaratan dijawab melalui RAG dari sumber PPID yang dikonfigurasi;
4. jawaban prosedural dapat menunjukkan referensi sumber yang digunakan;
5. PPID Agent tidak memberikan klaim prosedural ketika retrieval tidak memadai;
6. knowledge dari agent instansi lain tidak ikut terambil pada percakapan PPID;
7. data permohonan dikumpulkan dan divalidasi secara bertahap;
8. warga melihat ringkasan dan memberi konfirmasi sebelum pengajuan;
9. permohonan dibuat melalui MCP Adapter, bukan akses langsung ke penyimpanan;
10. nomor permohonan berasal dari lingkungan PPID;
11. warga dapat mengambil status melalui MCP Adapter;
12. kegagalan adapter tidak ditampilkan sebagai transaksi berhasil;
13. konteks agent lain tidak otomatis tersedia bagi PPID Agent;
14. admin PPID tidak dapat mengubah agent instansi lain;
15. perubahan agent dapat diuji, dipublikasikan, dan dikembalikan versinya, sedangkan perubahan sumber knowledge dapat diproses ulang; dan
16. petugas tetap menjadi pihak yang memproses dan memutuskan hasil administratif.

## Roadmap

1. **Validasi PPID** — petakan SOP, sumber knowledge, data wajib, sistem yang digunakan, dan kewenangan petugas.
2. **Prototype perjalanan warga** — uji alur dari cerita, jawaban berbasis sumber, hingga ringkasan dan konfirmasi.
3. **RAG PPID** — siapkan pengelolaan sumber, retrieval terisolasi, referensi jawaban, dan fallback ketika grounding tidak memadai.
4. **MCP Adapter PPID** — sediakan validasi, pembuatan permohonan, pelacakan status, dan sinkronisasi sumber bila diperlukan.
5. **MVP PPID** — bangun portal, Concierge, PPID Agent, Case View, consent, RAG, dan integrasi.
6. **Agent Management Workspace** — tambahkan konfigurasi skill, knowledge, pengujian, versioning, dan publikasi.
7. **Pengujian keamanan dan kegagalan** — uji isolasi knowledge, akses, prompt injection, kegagalan integrasi, dan duplikasi tindakan.
8. **Pilot terbatas** — gunakan bersama warga dan petugas dengan monitoring.
9. **Onboarding instansi kedua** — validasi fleksibilitas model pada sumber knowledge dan sistem yang berbeda.
10. **Perluasan ekosistem** — perluas layanan setelah tata kelola, RAG, dan pola integrasi terbukti.

## Arah Desain Produk

Gov-Agent harus terasa **resmi, jelas, tenang, dan manusiawi**, bukan seperti demo AI yang penuh efek visual.

- gunakan satu tindakan utama pada setiap tahap;
- tampilkan agent dan instansi yang sedang menangani warga;
- bedakan pesan warga, AI, petugas, dan sistem;
- tunjukkan kapan data berasal dari sistem instansi;
- tampilkan progres ketika agent mengumpulkan data atau menjalankan tindakan;
- gunakan warna status secara semantik;
- sampaikan gangguan tanpa jargon teknis berlebihan;
- hindari dashboard yang terlalu padat;
- sediakan alternatif formulir atau bantuan petugas; dan
- desain untuk perangkat mobile serta tingkat literasi digital yang beragam.

Referensi visual dan token desain tersedia di [`atlassian.design.md`](./atlassian.design.md). Referensi digunakan untuk prinsip hierarki yang tenang, satu aksi utama per tahap, disiplin warna, dan pemisahan peran komponen, bukan untuk menyalin identitas mereknya.

## Positioning

Gov-Agent tidak diposisikan sebagai chatbot pemerintah atau sistem pusat yang menggantikan aplikasi instansi.

> **Gov-Agent adalah platform agent layanan publik yang mengubah bahasa warga menjadi proses pada sistem resmi instansi melalui MCP Adapter yang terkontrol, dapat diaudit, dan tetap dikendalikan manusia.**

Konsep ini dirangkum sebagai:

> **One public experience, many government systems.**

atau:

> **From Story to Service — dari cerita warga menuju layanan resmi.**

## Referensi

- [Bappeda Kabupaten Bojonegoro — Bojonegoro Terpilih sebagai Percontohan Pemerintah Daerah Terbuka](https://bappeda.bojonegorokab.go.id/berita/baca/16)
- [Model Context Protocol](https://modelcontextprotocol.io/)
- [Atlassian Design Reference](./atlassian.design.md)
