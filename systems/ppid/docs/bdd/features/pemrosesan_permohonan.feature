# language: id
Fitur: Pemrosesan permohonan informasi
  Sebagai admin PPID
  Saya ingin menyetujui atau menolak permohonan pending
  Agar pemohon memperoleh hasil yang jelas

  Skenario: Menyetujui dengan jawaban teks
    Dengan permohonan berstatus pending
    Ketika admin menyetujui dengan jawaban teks
    Maka status menjadi approved dan waktu pemrosesan tercatat

  Skenario: Menyetujui dengan berkas hasil
    Dengan permohonan berstatus pending
    Ketika admin menyetujui dengan satu berkas hasil yang valid
    Maka pemohon dapat mengunduh hasil hanya menggunakan tiket dan NIK yang cocok

  Skenario: Persetujuan kosong ditolak
    Dengan permohonan berstatus pending
    Ketika admin menyetujui tanpa jawaban maupun berkas
    Maka server menolak perubahan status

  Skenario: Menolak dengan alasan
    Dengan permohonan berstatus pending
    Ketika admin menolak dengan alasan yang tidak kosong
    Maka status menjadi rejected dan alasan dapat dilihat pemohon

  Skenario: Status terminal
    Dengan permohonan telah approved atau rejected
    Ketika admin mencoba memprosesnya kembali
    Maka server menolak perubahan
