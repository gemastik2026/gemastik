# Frontend Portal PPID

SPA React untuk portal publik dan dashboard admin PPID Kabupaten Bojonegoro.
Konfigurasi lengkap, route, deployment, dan migrasi tersedia di
[README proyek](../../README.md).

```bash
npm ci
npm run dev
npm run lint
npm run build
```

Pada development, Vite meneruskan request `/api` ke API NestJS di
`http://localhost:8000`. Image production menggunakan Nginx sebagai static
server sekaligus gateway API.
