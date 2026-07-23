# language: id
Fitur: Keberatan Informasi
  Sebagai pemohon informasi
  Saya ingin mengajukan keberatan berdasarkan UU KIP Pasal 35
  Agar Atasan PPID dapat memberikan tanggapan tertulis

  Skenario: Mengirim keberatan yang valid
    Dengan nama dan email pemohon cocok dengan nomor permohonan yang dikeberatkan
    Dan pemohon mengisi identitas, jenis keberatan, alasan, dan kasus posisi
    Dan pemohon menyetujui pernyataan kebenaran data
    Ketika formulir keberatan dikirim
    Maka sistem menyimpan keberatan untuk diproses admin
    Dan sistem menampilkan nomor registrasi keberatan yang unik

  Skenario: Jenis keberatan harus sesuai UU KIP Pasal 35
    Ketika pemohon mengirim jenis keberatan di luar tujuh pilihan yang tersedia
    Maka server menolak pengajuan tanpa menyimpan keberatan

  Skenario: Halaman menjelaskan alur keberatan
    Ketika pengunjung membuka layanan Keberatan Informasi
    Maka halaman menjelaskan batas tanggapan Atasan PPID paling lambat 20 hari
    Dan halaman menjelaskan penyampaian putusan paling lambat 2 hari kerja
    Dan halaman menjelaskan pengajuan ke Komisi Informasi paling lambat 14 hari kerja setelah putusan diterima

  Skenario: Pernyataan wajib disetujui
    Ketika pemohon mengirim formulir tanpa menyetujui pernyataan
    Maka server menolak pengajuan dan menjelaskan field yang wajib diperbaiki

  Skenario: Nomor permohonan wajib diisi
    Ketika pemohon mengirim formulir tanpa nomor permohonan yang dikeberatkan
    Maka server menolak pengajuan tanpa mengungkap data permohonan lain

  Skenario: Referensi permohonan tidak cocok
    Ketika nama atau email pengaju tidak cocok dengan nomor permohonan yang dikeberatkan
    Maka server memberikan respons generik tanpa mengungkap data pemohon terdaftar

  Skenario: Satu keberatan untuk satu permohonan
    Dengan keberatan untuk suatu nomor permohonan telah tercatat
    Ketika pemohon mengajukan keberatan kedua untuk permohonan yang sama
    Maka server menolak pengajuan kedua tanpa membuat registrasi baru

  Skenario: Berkas pendukung tidak valid
    Ketika pemohon mengunggah selain PDF, DOC, DOCX, JPG, JPEG, atau PNG atau melebihi 10 MiB
    Maka server menolak berkas dan tidak menyimpan file tersebut

  Skenario: Admin memberikan tanggapan
    Dengan admin telah login
    Dan keberatan masih menunggu tanggapan
    Ketika admin menyimpan tanggapan tertulis yang valid
    Maka tanggapan, waktu pemrosesan, dan admin pemroses tercatat
    Dan keberatan yang telah ditanggapi tidak dapat diproses ulang melalui UI biasa

  Skenario: Tanggapan kosong ditolak
    Dengan admin telah login
    Dan keberatan masih menunggu tanggapan
    Ketika admin menyimpan tanggapan kosong
    Maka server menolak perubahan status
