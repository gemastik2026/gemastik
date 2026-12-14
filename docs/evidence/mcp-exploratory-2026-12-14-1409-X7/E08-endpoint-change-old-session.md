# E08-endpoint-change-old-session

URL: http://localhost:3000/

```yaml
- main:
  - link "Pemkab Bojonegoro":
    - /url: "#beranda"
    - img "Lambang Kabupaten Bojonegoro"
    - text: PEMKAB BOJONEGORO
  - navigation "Navigasi utama":
    - link "Beranda":
      - /url: "#beranda"
    - link "Berita":
      - /url: "#berita"
    - link "Profil":
      - /url: "#profil"
    - link "Informasi":
      - /url: "#informasi"
    - link "Agenda":
      - /url: "#agenda"
    - link "Regulasi":
      - /url: "#regulasi"
    - link "Media Center":
      - /url: "#media"
    - link "Web GIS City":
      - /url: "#gis"
    - link "ID/EN":
      - /url: "#bahasa"
    - button "Cari"
  - paragraph: SELAMAT DATANG DI SITUS RESMI
  - heading "PEMKAB BOJONEGORO" [level=1]
  - button "Buka percakapan Gov-Agent"
  - textbox "Tanyakan layanan publik"
  - button "Lampirkan berkas"
  - button "Kirim pertanyaan" [disabled]
- dialog "Gov-Agent":
  - banner:
    - heading "Gov-Agent" [level=2]
    - button "Buat chat baru"
    - button "Tutup Gov-Agent"
  - tabpanel:
    - region "Percakapan":
      - paragraph: Cek status contoh melalui Fixture A dengan kata uji-warga
      - paragraph: Setujui pemilihan layanan.
      - paragraph:
        - text: Layanan Fixture A dari Dukcapil aktif. Halo! Dukcapil menyediakan layanan Fixture A yang bertujuan untuk menangani keperluan terkait Fixture A. Sebagai langkah pertama, Anda dapat menggunakan tool
        - code: fixture.status
        - text: untuk memeriksa status Anda secara mandiri.
      - paragraph: Tolong periksa status contohnya dengan kata uji-warga
      - paragraph: Layanan Fixture A dari Dukcapil sudah tidak tersedia bagi warga karena publikasinya ditarik. Sesi lama dihentikan dan tidak ada panggilan layanan yang dijalankan. Silakan cari layanan lain untuk melanjutkan.
    - textbox "Ketik pertanyaan Anda":
      - /placeholder: Ketik pertanyaan Anda di sini…
    - button "Lampirkan berkas"
    - text: 0/500
    - button "Kirim pesan" [disabled]
- region "Notifications alt+T"
- alert
```
