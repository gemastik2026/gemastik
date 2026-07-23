# language: id
Fitur: Data Permohonan Informasi
  Sebagai masyarakat
  Saya ingin melihat arsip permohonan yang telah selesai diproses
  Agar transparansi layanan PPID tersedia tanpa membuka data pribadi pemohon

  Skenario: Hanya menampilkan permohonan selesai
    Dengan terdapat permohonan pending, disetujui, dan ditolak
    Ketika pengunjung membuka Data Permohonan Informasi
    Maka arsip hanya menampilkan permohonan yang telah selesai diproses
    Dan data ditampilkan berhalaman dari yang terbaru

  Skenario: Memfilter arsip
    Dengan arsip memuat permohonan dari beberapa tahun dan keputusan
    Ketika pengunjung mencari ringkasan informasi serta memilih keputusan dan tahun
    Maka arsip hanya menampilkan data yang sesuai seluruh filter

  Skenario: Arsip melindungi data pribadi
    Ketika pengunjung meminta daftar arsip
    Maka respons hanya memuat ID record, nomor registrasi, tanggal, ringkasan informasi, dan status keputusan
    Dan respons tidak memuat nama, NIK, alamat, telepon, email, KTP, ToR, tujuan, atau metode penerimaan
    Dan respons tidak memuat jawaban admin atau alasan penolakan yang berupa teks bebas
    Dan arsip tidak menyediakan tautan untuk mengunduh dokumen privat atau hasil permohonan

  Skenario: Filter tidak menemukan data
    Ketika pengunjung memilih filter yang tidak memiliki hasil
    Maka sistem menampilkan keadaan kosong tanpa mengungkap data lain
