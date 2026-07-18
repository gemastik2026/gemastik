# Desain README Gov-Agent

## Tujuan

Menyusun README tingkat tinggi berdasarkan `Gov-Agent_18-06.pdf` untuk membantu juri GEMASTIK memahami masalah, nilai inovasi, cara kerja, kelayakan MVP, dan arah pengembangan Gov-Agent secara cepat.

README berfungsi sebagai ringkasan konsep produk, bukan dokumentasi instalasi atau klaim bahwa seluruh fitur sudah selesai diimplementasikan.

## Audiens

Audiens utama adalah juri GEMASTIK. Informasi disusun dengan pendekatan *pitch-first*: manfaat dan diferensiasi produk muncul sebelum detail konseptual teknis.

## Sumber dan Batasan Isi

- Sumber utama adalah dokumen konsep `Gov-Agent_18-06.pdf` versi 1.0, Juni 2026.
- Isi harus tetap faktual dan tidak menambahkan kemampuan yang tidak dijelaskan dalam dokumen.
- Fitur yang masih berupa rencana ditulis sebagai konsep, fokus MVP, atau arah pengembangan, bukan sebagai fitur produksi yang sudah tersedia.
- Bagian metrik keberhasilan dan skenario demo GEMASTIK tidak dimasukkan sesuai keputusan pengguna.
- README ditulis dalam Bahasa Indonesia.

## Pendekatan Penyajian

README menggunakan narasi ringkas dan persuasif untuk menjawab lima pertanyaan utama juri:

1. Masalah publik apa yang diselesaikan?
2. Bagaimana Gov-Agent menyelesaikannya?
3. Apa yang membedakannya dari chatbot biasa?
4. Mengapa MVP PPID realistis dan relevan?
5. Bagaimana solusi ini dapat diperluas dengan aman?

Tabel digunakan untuk perbandingan atau rangkuman fitur, sedangkan diagram Mermaid sederhana digunakan hanya jika membantu menjelaskan arsitektur dan alur tanpa membuat README terlalu padat.

## Struktur README

1. **Judul dan elevator pitch** — definisi Gov-Agent dalam satu paragraf dan posisi sebagai lapisan percakapan serta otomasi awal layanan publik.
2. **Masalah layanan publik** — kanal tersebar, formulir sulit dipahami, data tidak lengkap, pertanyaan repetitif, dan status tidak transparan.
3. **Solusi dan proposisi nilai** — intent routing, pengumpulan data bertahap, ticketing, routing petugas, dan pelacakan status.
4. **Mengapa bukan chatbot biasa** — menunjukkan keluaran proses yang terukur: intent, data, tiket, routing, status, dan tindak lanjut.
5. **Target pengguna dan stakeholder** — warga, pemohon, petugas PPID, admin kabupaten, serta pengambil keputusan.
6. **Rangkuman fitur** — portal percakapan, router, agent dan skill, conversational form, RAG, ticketing, workspace petugas, tracking, builder, monitoring, serta dukungan model lokal.
7. **Alur kerja end-to-end** — perjalanan warga dari percakapan hingga status akhir, disertai peran petugas.
8. **Arsitektur konseptual** — hubungan portal, intent router, instansi agent, skill, knowledge base, ticketing, staff workspace, dan builder.
9. **Fokus MVP PPID** — tiga skill PPID, status layanan, alasan PPID dipilih, serta perluasan setelah MVP.
10. **Keamanan dan tata kelola AI** — data minimization, consent, RBAC, audit log, knowledge governance, RAG, fallback, dan human-in-the-loop.
11. **Roadmap** — validasi PPID, MVP, builder, uji coba, pilot, perluasan instansi, dan integrasi lanjutan.
12. **Ruang lingkup dan batasan** — fokus PPID, workspace terpusat, AI bukan pengambil keputusan final, bukan kanal darurat, dan MCP bukan syarat MVP.
13. **Referensi dokumen konsep** — tautan relatif ke PDF sumber dan referensi pendukung yang relevan dari dokumen.

## Akurasi Terminologi

- **Gov-Agent Portal** adalah pintu masuk percakapan warga.
- **Instansi Agent** merepresentasikan satu stakeholder atau instansi.
- **Agent Skill** merepresentasikan satu proses layanan tertentu.
- **Integrated Agent Platform Builder** adalah builder konfigurasi layanan terstruktur, bukan editor prompt bebas.
- **RAG Knowledge Base** menyimpan SOP, FAQ, syarat, dan prosedur resmi.
- **Staff Workspace** adalah ruang kerja terpusat bagi petugas pada fase MVP.

## Kriteria Selesai

- Pembaca dapat memahami nilai utama Gov-Agent dalam bagian awal README.
- Diferensiasi Gov-Agent dari chatbot umum dijelaskan secara eksplisit.
- Fokus MVP PPID dan batasan peran AI terlihat jelas.
- Seluruh fitur dan roadmap konsisten dengan PDF sumber.
- Tidak ada bagian metrik keberhasilan atau skenario demo GEMASTIK.
- Tidak ada instruksi instalasi atau klaim status implementasi yang belum didukung repository.
