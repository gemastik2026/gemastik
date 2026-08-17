# Desain Deployment Diagram Gov-Agent Terfederasi (Gambar 3)

## Tujuan

Mengganti Gambar 3 pada `Proposal_GEMASTIK_XIX_Gov-Agent.docx` dengan deployment diagram PlantUML yang menunjukkan Gov-Agent sebagai platform terfederasi untuk berbagai instansi di Kabupaten Bojonegoro. Diagram harus menampilkan pola deployment yang dapat diperluas tanpa mengutamakan atau menyebut jenis instansi tertentu.

## Keputusan Desain

- Diagram menggunakan notasi deployment PlantUML: `node`, `artifact`, `database`, dan hubungan berlabel protokol.
- Arsitektur tetap dibagi menjadi Access Layer, Gov-Agent Platform Layer, dan Institution Layer.
- Institution Layer menggunakan contoh generik `Instansi A`, `Instansi B`, dan `Instansi ke-n` untuk memperlihatkan skalabilitas pola federasi.
- Setiap instansi mempertahankan Institution Adapter, sistem internal, data, aturan bisnis, keputusan, dan statusnya sendiri.
- Gov-Agent menyediakan titik interaksi dan orkestrasi bersama, tetapi tidak memperoleh akses database langsung atau mengambil alih kewenangan institusi.
- Semua label utama menggunakan Bahasa Indonesia. Istilah teknis baku seperti MCP, HTTPS, runtime, dan Service Skill tetap digunakan jika membuat topologi lebih presisi.

## Topologi Deployment

### Access Layer

Perangkat warga menjalankan browser sebagai artefak klien. Browser mengakses antarmuka percakapan Gov-Agent melalui HTTPS dan menerima respons, formulir, permintaan konfirmasi, serta hasil layanan.

### Gov-Agent Platform Layer

Node platform pusat memuat kelompok runtime berikut:

- Web dan API runtime sebagai pintu masuk permintaan warga.
- Agent Orchestrator untuk intent, state, perencanaan, respons, dan pemilihan Service Skill.
- Local Inference Runtime untuk inferensi model.
- Knowledge Services untuk akuisisi pengetahuan, LightRAG, entity graph, dan vector index.
- Governance Services untuk validasi, konfirmasi, audit log, serta conversation state.
- MCP Federation Gateway untuk menemukan dan memanggil tool terotorisasi milik instansi.

Hubungan internal digambar ringkas agar deployment topology tetap dominan dan tidak berubah menjadi component diagram.

### Institution Layer

Institution Layer menampilkan beberapa node institusi yang mengikuti pola sama:

1. Institution Adapter/MCP menerima pemanggilan tool bertipe dan berbatas kewenangan.
2. Adapter meneruskan operasi yang diizinkan ke sistem internal instansi.
3. Sistem internal mengembalikan hasil resmi, status, nomor registrasi, atau galat melalui adapter.
4. Penyimpanan data institusi tetap berada di dalam batas node instansi dan tidak diakses langsung oleh Gov-Agent.

Node `Instansi A`, `Instansi B`, dan `Instansi ke-n` menunjukkan bahwa instansi baru dapat ditambahkan dengan pola deployment yang sama tanpa mengubah inti platform.

## Aliran Koneksi

1. Browser warga berkomunikasi dengan Web/API Runtime melalui HTTPS.
2. Web/API Runtime meneruskan konteks ke Agent Orchestrator.
3. Orkestrator menggunakan inference, knowledge, Service Skill, validasi, dan audit di dalam batas platform.
4. Setelah validasi dan konfirmasi, MCP Federation Gateway mengirim typed tool call melalui kanal aman ke Institution Adapter yang dipilih.
5. Adapter berkomunikasi dengan sistem dan penyimpanan institusinya sendiri.
6. Hasil atau galat dikembalikan melalui jalur yang sama kepada orkestrator dan warga.

## Presentasi Visual

- Orientasi atas-ke-bawah: Access Layer, Gov-Agent Platform Layer, kemudian Institution Layer.
- Gov-Agent Platform menjadi node pusat yang secara visual menghubungkan satu akses warga dengan banyak node instansi.
- Node instansi disusun sejajar dan menggunakan elipsis visual antara `Instansi B` dan `Instansi ke-n` untuk menegaskan kemampuan perluasan.
- Warna biru digunakan untuk akses dan platform, sedangkan warna netral hangat digunakan untuk node institusi.
- Diagram tidak menggunakan judul internal karena caption dokumen sudah menjelaskan fungsi gambar.
- Label di dalam node dibuat pendek agar terbaca pada lebar halaman A4.

## Caption

Caption Gambar 3 diperbarui menjadi:

> Gambar 3. Deployment arsitektur tiga lapis Gov-Agent sebagai platform terfederasi untuk integrasi berbagai instansi Kabupaten Bojonegoro.

## Artefak

- `docs/diagrams/gambar-3-arsitektur-gov-agent.puml`
- `docs/diagrams/gambar-3-arsitektur-gov-agent.png`
- `Proposal_GEMASTIK_XIX_Gov-Agent.docx` dengan media dan caption Gambar 3 yang diperbarui

## Verifikasi

- Kroki mengembalikan HTTP 200 dan keluaran teridentifikasi sebagai PNG valid.
- Pemeriksaan visual memastikan semua node, protokol, dan pola `Instansi A ... Instansi ke-n` terbaca tanpa tumpang tindih.
- Rasio gambar pada drawing extent Word mengikuti rasio PNG agar diagram tidak terdistorsi.
- Paket DOCX lolos pemeriksaan ZIP dan dapat dirender oleh LibreOffice.
- PDF hasil render memuat deployment diagram tepat sebelum caption Gambar 3 yang baru.
- Penggantian gambar tidak mengubah media atau caption gambar lain.
