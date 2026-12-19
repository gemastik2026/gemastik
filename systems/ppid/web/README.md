# Portal web PPID

[PPID](../README.md) · [Rute API](../README.md#rute-api) · [Skenario BDD](../docs/bdd/README.md)

Aplikasi React untuk portal publik dan dasbor admin. Untuk menjalankan
seluruh sistem, gunakan [mulai cepat PPID](../README.md#mulai-cepat).

## Pengembangan frontend di host

Siapkan [dependensi](../../../CONTRIBUTING.md) dan API PPID. Pastikan port
5173 tersedia. Dari root repositori, jalankan perintah berikut.

```sh
npm run dev --workspace @gemastik/ppid-web
```

Buka [portal](http://localhost:5173). [Vite](vite.config.ts) meneruskan `/api`
ke `http://localhost:8000` atau `VITE_API_PROXY_TARGET` jika diatur.
Pada produksi, Nginx menyajikan aset statis dan meneruskan permintaan API.

## Pengujian

```sh
npm run lint --workspace @gemastik/ppid-web
npm test --workspace @gemastik/ppid-web
npm run build --workspace @gemastik/ppid-web
```

## Catatan desain

- Pilihan sidebar desktop disimpan pada cookie `sidebar_state`; drawer mobile
  selalu ditutup saat rute berubah dan fokus dikembalikan ke tombol header.
- Kegagalan memuat ringkasan antrean tidak boleh memblokir navigasi maupun
  halaman koleksi, sehingga penghitung disembunyikan dan pengguna tetap dapat
  berpindah halaman.
- Durasi kalender memakai 24 jam dan hanya dibulatkan saat ditampilkan. Waktu
  berjalan berjangkar pada waktu server saat data dimuat, lalu mengikuti jam
  perangkat tanpa menulis ke basis data.
- Konfigurasi Nginx membatasi laju pencarian status dan pengajuan publik per
  alamat IP, serta hanya memercayai header `X-Forwarded-For` dari jaringan
  proksi privat sesuai CIDR deployment.
- Ekspor nonkomponen dipisahkan dari berkas komponen agar React Refresh tetap
  bekerja: varian tombol di `components/ui/button-variants.ts`, konteks sidebar
  di `components/ui/sidebar-context.ts`, dan hook/konteks di berkas `.ts`
  masing-masing.
