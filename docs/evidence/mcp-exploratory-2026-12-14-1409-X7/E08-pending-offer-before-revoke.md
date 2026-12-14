# E08-pending-offer-before-revoke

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
      - region "Pilih layanan":
        - heading "Pilih layanan" [level=3]
        - paragraph: Dukcapil · Fixture A
        - text: 14 Des, 21.43
        - paragraph: Layanan fixture A
        - button "Aktifkan Fixture A"
        - button "Tolak"
        - button "Tutup"
    - textbox "Ketik pertanyaan Anda":
      - /placeholder: Ketik pertanyaan Anda di sini…
    - button "Lampirkan berkas"
    - text: 0/500
    - button "Kirim pesan" [disabled]
- region "Notifications alt+T"
- alert
```
