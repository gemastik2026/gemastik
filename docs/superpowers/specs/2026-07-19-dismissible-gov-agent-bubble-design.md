# Desain Bubble Gov-Agent yang Dapat Ditutup

## Tujuan

Menambahkan kontrol tutup pada bubble teks “Butuh bantuan layanan? Chat dengan Gov-Agent” tanpa menghilangkan tombol maskot Gov-Agent.

## Perilaku

- Bubble menampilkan tombol ikon “×” dengan nama aksesibel “Tutup pemberitahuan Gov-Agent”.
- Menekan tombol tutup hanya menyembunyikan bubble teks.
- Maskot tetap terlihat dan tetap membuka dialog Gov-Agent saat ditekan.
- Bubble tetap tersembunyi selama halaman aktif, termasuk setelah dialog Gov-Agent dibuka lalu ditutup.
- Memuat ulang halaman mengembalikan bubble ke keadaan awal, yaitu terlihat ketika pemicu floating aktif.

## Arsitektur

Komponen `GovAgent` menyimpan status apakah bubble sudah ditutup karena komponen ini tetap terpasang ketika `FloatingAgent` sementara dilepas saat dialog terbuka. `FloatingAgent` menerima status visibilitas dan callback penutupan melalui props. Penyimpanan browser tidak digunakan karena status memang harus kembali ke keadaan awal setelah reload.

## Antarmuka dan Aksesibilitas

Tombol tutup ditempatkan di sudut kanan atas bubble, memiliki target klik yang memadai, dan menggunakan label aksesibel yang menjelaskan bahwa kontrol menutup pemberitahuan, bukan menutup Gov-Agent. Bubble tetap bersifat pelengkap visual, sedangkan maskot mempertahankan nama aksesibel dan perilakunya saat ini.

## Pengujian

Tes komponen memverifikasi bahwa:

1. Bubble terlihat ketika floating agent muncul.
2. Menekan tombol tutup menghilangkan bubble tetapi tidak menghilangkan tombol maskot.
3. Maskot tetap dapat membuka dialog setelah bubble ditutup.
4. Setelah dialog ditutup dan floating agent muncul kembali, bubble tetap tersembunyi.

## Di Luar Lingkup

- Menyimpan preferensi penutupan ke `localStorage`, `sessionStorage`, cookie, atau backend.
- Menutup seluruh widget Gov-Agent.
- Mengubah kapan floating agent muncul atau cara dialog Gov-Agent bekerja.
