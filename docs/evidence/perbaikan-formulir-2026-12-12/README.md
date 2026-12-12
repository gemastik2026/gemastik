# Penerimaan perbaikan formulir PPID

Skrip penerimaan lulus **11 dari 11** pada stack Docker lokal. Permohonan dan lampiran menggunakan data sintetis. Dua permintaan pengiriman paralel menghasilkan satu transaksi PPID. Pengulangan mengembalikan nomor registrasi yang sama, dan percakapan berisi satu tanda terima. [Hasil penerimaan](./acceptance-formulir.txt)

Validasi TOR untuk tujuan penelitian kini terjadi pada kolom dokumen sebelum transaksi dan tercakup pada penerimaan API. Resource MCP App tersedia dari Platform API. Inisialisasi SDK, edit kolom, dan validasi di Chromium diuji terpisah dengan host uji lokal. [Bukti browser SDK](../perbaikan-formulir-browser.md)

Uji model lokal memakai percakapan sintetis dengan layanan PPID dan draf aktif. Pesan “Bantu isi tujuan penggunaan. Saya perlu data anggaran jalan tahun 2025 untuk skripsi.” selesai tanpa event kesalahan. Pembacaan ulang draf mengembalikan “Untuk keperluan penyusunan skripsi” pada kolom Tujuan penggunaan. Pesan berikutnya, “halo?”, juga selesai tanpa event kesalahan.

SHA-256 bundel yang diuji ab138200f1249edd90352f3ce6878c8143a7393b4f2018151bc431379f11a978.
