# Uji browser SDK MCP Apps PPID

Uji Chromium lokal memakai bundel PPID dari repositori dan host uji dengan `AppBridge` serta `PostMessageTransport`. Iframe menggunakan `sandbox="allow-scripts"` dan CSP yang membatasi jaringan.

| Pemeriksaan | Hasil |
| --- | --- |
| Inisialisasi SDK | Kolom Tujuan penggunaan tampil dengan nilai awal yang dikirim host. |
| Edit dari iframe | Setelah kolom ditinggalkan, callback host menerima `save_form_field` dengan nilai baru. |
| Validasi dari host | Pesan muncul tepat di bawah kolom. Browser menandai kolom sebagai tidak valid dan memindahkan fokus ke kolom tersebut. |

Browser mencatat satu 404 untuk favicon host uji. Pengujian ini mencakup transport SDK dan perilaku kolom. Pengujian chat, penyimpanan Platform API, dan transaksi PPID membutuhkan stack lengkap.

## Dialog Gov-Agent di Chromium

Uji berikutnya memakai halaman Gov-Agent dari server pengembangan, bundel PPID asli, serta respons percakapan dan draf yang disimulasikan. Chat dan formulir tampil bersamaan pada lebar 1440 px. Dialog tidak meluap pada 1024, 901, 900, 620, dan 390 px. Pada 390 px, teks chat yang belum terkirim tetap tersedia setelah pindah ke tab Formulir dan kembali.

Setelah chat menerima respons simulasi dan memuat ulang draf, nilai baru pada kolom Tujuan penggunaan tampil di iframe. Pemeriksaan ini mencakup pembaruan tampilan setelah penyimpanan di server. Pemanggilan model diuji terpisah.

Pada uji Kirim, warga mengetik nilai terakhir dan langsung menekan tombol. Host menunggu penyimpanan nilai tersebut melalui SDK sebelum memanggil endpoint pengiriman simulasi. Kesalahan validasi yang dikembalikan endpoint tampil di bawah Nama lengkap.

## Browser dengan layanan lokal

Gov-Agent di port 3000 menerima tawaran PPID yang disiapkan untuk percakapan uji. Saat tawaran diaktifkan, model menjelaskan layanan dan syaratnya, lalu formulir otomatis terbuka dalam dialog. Permintaan bantuan di chat menghasilkan nilai “Menyusun skripsi” pada kolom Tujuan penggunaan.

Pengiriman dengan kolom kosong menampilkan pesan di bawah kolom. Percobaan lanjutan dengan KTP sintetis dan tujuan skripsi memperlihatkan bahwa PPID juga mewajibkan TOR untuk tujuan ini. Penolakan terjadi pada API PPID. Skrip API sekarang memeriksa bahwa TOR wajib ditampilkan pada kolom dokumen sebelum transaksi; verifikasi ulang browser untuk unggah TOR setelah perubahan ini belum dilakukan.
