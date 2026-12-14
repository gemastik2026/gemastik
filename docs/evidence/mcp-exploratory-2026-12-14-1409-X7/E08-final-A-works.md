# E08-final-A-works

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
    - text: Fixture A · Dukcapil
    - button "Akhiri layanan"
    - button "Buat chat baru"
    - button "Tutup Gov-Agent"
  - tabpanel:
    - region "Percakapan":
      - paragraph: Cek status contoh melalui Fixture A dengan kata uji-warga
      - paragraph: Setujui pemilihan layanan.
      - paragraph: Layanan Fixture A dari Dukcapil aktif. Layanan fixture A
      - paragraph: Tolong periksa status contohnya dengan kata uji-warga
      - paragraph: "Status contoh untuk kata \"uji-warga\" adalah: {\"server\":\"A\",\"status\":\"contoh\",\"query\":\"uji-warga\"}"
    - textbox "Ketik pertanyaan Anda":
      - /placeholder: Ketik pertanyaan Anda di sini…
    - button "Lampirkan berkas"
    - text: 0/500
    - button "Kirim pesan" [disabled]
- region "Notifications alt+T"
- alert
```
