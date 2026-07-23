# language: id
Fitur: Autentikasi admin
  Sebagai admin PPID
  Saya ingin masuk menggunakan cookie sesi yang aman
  Agar endpoint administrasi terlindungi

  Skenario: Login berhasil
    Dengan akun admin aktif
    Ketika admin mengirim username dan password yang benar
    Maka server menetapkan cookie HttpOnly
    Dan admin dapat membuka dashboard

  Skenario: Akses admin tanpa sesi
    Ketika pengguna tanpa sesi membuka endpoint admin
    Maka server menolak akses

  Skenario: Logout
    Dengan admin telah login
    Ketika admin logout
    Maka cookie sesi dihapus
    Dan endpoint admin kembali menolak akses
