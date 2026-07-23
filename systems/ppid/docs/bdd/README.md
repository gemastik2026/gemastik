# Spesifikasi BDD Portal Layanan PPID

Folder ini memuat skenario penerimaan tingkat produk untuk portal publik dan
dashboard admin. Pengujian API yang dapat dieksekusi berada di
`backend/tests/`; skenario di sini sengaja tidak bergantung pada browser atau
service eksternal.

Ruang lingkup BDD berfokus pada tiga layanan:

1. Permohonan Informasi;
2. Keberatan Informasi; dan
3. Data Permohonan Informasi yang telah selesai diproses.

Skenario juga mencakup autentikasi admin, dashboard, pemrosesan permohonan,
tanggapan keberatan, validasi berkas, serta perlindungan data pribadi pada
arsip transparansi. Portal tidak memiliki publikasi artikel atau CMS Informasi
Publik.
