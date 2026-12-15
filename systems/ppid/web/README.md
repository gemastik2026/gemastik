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
