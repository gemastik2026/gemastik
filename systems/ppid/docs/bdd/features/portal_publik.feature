# language: id
Fitur: Layanan Permohonan Informasi
  Sebagai masyarakat
  Saya ingin mengajukan dan memeriksa permohonan informasi
  Agar layanan PPID dapat diakses tanpa akun

  Skenario: Navigasi menampilkan tiga layanan
    Dengan pengunjung membuka menu Layanan
    Maka dropdown menampilkan Permohonan Informasi dengan identitas warna biru
    Dan dropdown menampilkan Keberatan Informasi dengan identitas warna merah
    Dan dropdown menampilkan Data Permohonan Informasi dengan identitas warna dark teal
    Dan navbar tidak menampilkan menu Informasi Publik

  Skenario: Mengirim permohonan yang valid
    Dengan pengunjung mengisi identitas, rincian, tujuan, metode, dan KTP yang valid
    Ketika formulir permohonan dikirim
    Maka sistem menyimpan permohonan berstatus pending
    Dan sistem menampilkan nomor tiket yang unik

  Skenario: Memeriksa status dengan tiket dan NIK
    Dengan sebuah permohonan telah diproses
    Ketika pengunjung memasukkan tiket dan NIK yang cocok
    Maka sistem menampilkan status, ringkasan, jawaban atau alasan, dan berkas hasil
    Dan sistem tidak menampilkan alamat, kontak, KTP, atau ToR

  Skenario: Kredensial status tidak cocok
    Ketika pengunjung memasukkan tiket atau NIK yang salah
    Maka sistem memberikan respons generik tanpa mengungkap keberadaan permohonan
