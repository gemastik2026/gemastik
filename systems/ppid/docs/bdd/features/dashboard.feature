# language: id
Fitur: Dashboard admin
  Sebagai admin PPID
  Saya ingin melihat ringkasan operasional
  Agar dapat memprioritaskan permohonan

  Skenario: Melihat ringkasan
    Dengan admin telah login
    Ketika admin membuka dashboard
    Maka sistem menampilkan statistik permohonan dan keberatan
    Dan sistem menampilkan tren 30 hari serta pengajuan terbaru
    Dan dashboard tidak menampilkan status WhatsApp, AI, vector, Redis, atau scraper
