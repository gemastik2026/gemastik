# E04-warga-fixture-a-answer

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
      - paragraph: Saya ingin memeriksa status contoh Fixture A
      - paragraph: Saya tidak menemukan informasi mengenai "Fixture A" dalam katalog layanan resmi.
      - paragraph: "Agar saya dapat membantu Anda memeriksa status tersebut, mohon informasikan instansi atau jenis pengajuan yang dimaksud (misalnya: perizinan DPMPTSP, dokumen Dukcapil, atau permohonan informasi PPID)."
    - textbox "Ketik pertanyaan Anda":
      - /placeholder: Ketik pertanyaan Anda di sini…
    - button "Lampirkan berkas"
    - text: 0/500
    - button "Kirim pesan" [disabled]
- region "Notifications alt+T"
- alert
```
