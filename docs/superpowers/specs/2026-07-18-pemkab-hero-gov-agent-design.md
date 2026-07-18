# Desain Hero Pemkab Bojonegoro dengan Gov-Agent

## Tujuan

Membangun prototipe interaktif halaman beranda Pemkab Bojonegoro berbasis Next.js yang mempertahankan identitas visual pemerintah daerah sekaligus menjadikan Gov-Agent sebagai pintu masuk layanan publik yang mudah ditemukan dan digunakan.

Prototipe berfokus pada pengalaman frontend. Percakapan dan respons Gov-Agent disimulasikan di sisi klien tanpa integrasi backend atau API AI.

## Arah Visual

Pendekatan yang dipilih adalah **modernisasi identitas asli**. Halaman mempertahankan logo Pemkab, ilustrasi landmark Bojonegoro, nuansa biru pemerintahan, serta kesan resmi dari situs referensi. Komposisi diperbarui dengan tipografi modern, ruang putih yang lega, permukaan transparan, bayangan lembut, dan aksen biru Gov-Agent.

Mascot Gov-Agent menggunakan aset visual yang diberikan pengguna dan diposisikan sebagai pendamping layanan, bukan dekorasi utama. Tampilan harus terasa ramah bagi warga tanpa mengurangi kredibilitas institusi.

## Struktur Halaman

### Navigasi

Navigasi berada transparan di bagian atas hero tanpa bidang, border, atau bayangan tersendiri. Struktur desktop mengikuti situs resmi: logo serta nama Pemkab Bojonegoro, Beranda, Berita, Profil, Informasi, Agenda, Regulasi, Media Center, Web GIS City, ID/EN, dan pencarian. Warna diselaraskan dengan sistem visual baru menggunakan teks navy dan indikator aktif biru. Pada layar kecil, menu utama diringkas menjadi tombol menu tanpa menghilangkan identitas instansi atau akses ke Gov-Agent.

### Hero

Hero memenuhi sebagian besar tinggi viewport pertama dan mengadaptasi komposisi sambutan resmi dari situs lama. Konten utama terdiri dari:

- logo Pemkab sebagai pusat komposisi;
- teks “SELAMAT DATANG DI SITUS RESMI” dan “PEMKAB BOJONEGORO”; dan
- ilustrasi landmark Bojonegoro dari aset situs lama sebagai latar atau elemen panggung bagian bawah.

Teks sambutan merupakan bagian identitas resmi, bukan eyebrow pemasaran tambahan.

### Chat di Bawah Hero

Chat bar besar ditempatkan dalam alur dokumen tepat setelah batas akhir hero, bukan menumpuk di atas ilustrasi landmark. Bar memiliki placeholder “Ceritakan kebutuhan Anda…”, ikon percakapan, dan tombol kirim biru. Interaksi klik atau keyboard membuka overlay Gov-Agent.

### Konten Lanjutan

Setelah hero tersedia bagian layanan populer dan informasi singkat. Konten ini memberi kelanjutan yang masuk akal pada halaman serta menyediakan jarak scroll yang cukup untuk menguji perubahan chat bar menjadi mascot floating.

## Overlay Gov-Agent

Overlay terbuka di atas halaman dengan ukuran besar, sekitar 88% lebar dan 86% tinggi viewport pada desktop. Backdrop gelap transparan dan blur memisahkan overlay dari halaman tanpa membuat pengguna kehilangan konteks.

Header overlay memuat ikon chat, nama Gov-Agent, label Beta, dan tombol tutup. Area utama memuat:

- sapaan dan penjelasan singkat peran Gov-Agent;
- mascot pada sisi kanan untuk layar yang cukup lebar;
- enam topik cepat: Persyaratan KTP, Perizinan Usaha, Cek Bansos, Layanan Kesehatan, Pajak Daerah, serta Laporan & Pengaduan;
- riwayat percakapan simulasi;
- input pesan, tombol lampiran, penghitung karakter, dan tombol kirim; serta
- catatan keamanan dan perlindungan data.

Pada mobile, overlay menggunakan hampir seluruh layar dengan margin aman kecil. Kartu topik menjadi satu kolom atau grid dua kolom sesuai lebar layar. Mascot besar dapat disembunyikan bila mengganggu ruang percakapan.

## Perilaku Interaksi

1. Menekan chat bar membuka overlay dan memindahkan fokus ke input pesan.
2. Menekan salah satu topik cepat mengisi percakapan dengan pertanyaan warga dan respons Gov-Agent yang relevan.
3. Mengirim teks nonkosong menambahkan pesan pengguna, menampilkan indikator mengetik singkat, lalu menambahkan respons simulasi.
4. Pesan kosong tidak dikirim. Input dibatasi hingga 500 karakter.
5. Overlay dapat ditutup dengan tombol tutup, klik backdrop, atau tombol Escape.
6. Selama overlay terbuka, scroll halaman dikunci dan fokus keyboard tetap berada di dalam dialog.
7. Ketika chat bar tidak lagi terlihat setelah pengguna menggulir melewatinya, tombol mascot muncul di kanan bawah bersama tooltip “Butuh bantuan layanan?”. Tombol memakai karakter Gov-Agent yang sama persis dengan mascot dalam overlay—wajah, ikat kepala batik, headphone, dan seragamnya konsisten.
8. Mascot floating tidak tampil ketika chat bar terlihat, pengguna belum melewati chat bar, atau overlay sedang terbuka.
9. Menekan mascot floating membuka overlay yang sama.
10. Preferensi `prefers-reduced-motion` dihormati dengan mengurangi atau menonaktifkan animasi masuk, mengambang, dan transisi dekoratif.

## Arsitektur Komponen

- `app/page.tsx` menyusun halaman dan data statis layanan.
- `components/site-header.tsx` menangani navigasi desktop dan mobile.
- `components/hero.tsx` menangani konten hero, ilustrasi, statistik, dan chat bar.
- `components/gov-agent.tsx` menjadi pengelola state overlay, percakapan simulasi, dan visibilitas mascot floating.
- `components/gov-agent-dialog.tsx` merender dialog, topik cepat, pesan, input, focus management, dan aksi tutup.
- `components/floating-agent.tsx` merender mascot dan tooltip kanan bawah.
- `components/service-sections.tsx` merender konten lanjutan setelah hero.
- `lib/gov-agent.ts` menyimpan tipe pesan, daftar topik, dan generator respons simulasi deterministik.

Komponen server digunakan untuk struktur statis. Hanya pengelola Gov-Agent, dialog, navigasi mobile, dan observasi visibilitas yang menjadi komponen klien.

## Alur Data

State percakapan tersimpan lokal selama sesi halaman. Chat bar dan mascot memanggil handler pembuka yang sama. `IntersectionObserver` mengamati sentinel chat bar dan state tambahan menandai bahwa pengguna telah benar-benar menggulir melewati area tersebut. Dengan demikian mascot tidak muncul saat halaman pertama dimuat atau ketika pengguna berada di atas chat bar.

Respons simulasi dipilih secara deterministik berdasarkan topik cepat atau kata kunci sederhana dalam pesan. Tidak ada network request, penyimpanan data pribadi, cookie, atau local storage.

## Aksesibilitas

- Overlay menggunakan semantik dialog, `aria-modal`, nama yang jelas, dan focus trap.
- Fokus dikembalikan ke pemicu terakhir ketika dialog ditutup.
- Semua kontrol memiliki label aksesibel dan target sentuh minimum yang memadai.
- Warna teks dan kontrol memenuhi kontras yang layak pada latar terang maupun biru.
- Interaksi penting tidak bergantung pada hover atau animasi.
- Form dapat dikirim dengan Enter, sedangkan Shift+Enter membuat baris baru.

## Penanganan Kondisi Tepi

- Pesan kosong atau hanya whitespace diabaikan.
- Ketika respons simulasi sedang disiapkan, pengiriman berikutnya dinonaktifkan untuk mencegah urutan pesan membingungkan.
- Timer respons dibersihkan ketika dialog atau komponen dilepas.
- Jika `IntersectionObserver` tidak tersedia, handler scroll pasif digunakan sebagai fallback untuk menentukan posisi chat bar.
- Asset yang gagal dimuat tetap menyisakan struktur hero dan label aksesibel yang dapat dipahami.

## Pengujian dan Kriteria Selesai

Pengujian otomatis memverifikasi:

- chat bar dan mascot membuka dialog;
- Escape, backdrop, dan tombol tutup menutup dialog;
- topik cepat serta pesan manual menghasilkan percakapan simulasi;
- pesan kosong tidak terkirim dan batas 500 karakter diterapkan;
- mascot hanya muncul setelah chat bar dilewati;
- focus management dan atribut dialog tersedia; dan
- halaman dapat dibangun tanpa error TypeScript atau lint.

Pengujian browser dilakukan pada ukuran desktop dan mobile. Hasil akhir harus memastikan overlay mendekati 80% viewport pada desktop, tidak overflow pada mobile, mascot tidak menutupi kontrol penting, dan tampilan browser sejalan dengan referensi visual serta spesifikasi ini.

## Batasan Cakupan

- Tidak ada backend, autentikasi, database, streaming model AI, atau integrasi tiket nyata.
- Tombol lampiran hanya bersifat presentasional dan tidak mengunggah berkas.
- Menu navigasi serta kartu layanan tidak mengarah ke halaman produksi lain.
- Prototipe tidak menyimpan atau mengirim data pengguna.
