# Skenario penerimaan portal PPID

[PPID](../../README.md) · [Artefak desain](../artefak/README.md)

Skenario Gherkin mendeskripsikan perilaku yang diharapkan pada portal dan
dasbor admin. Gunakan [tes API](../../api/test/) serta [panduan verifikasi PPID](../../README.md#pengujian-dan-verifikasi)
untuk memeriksa implementasi.

| Pengguna | Skenario                                                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Warga    | [Portal publik](features/portal_publik.feature) · [Keberatan](features/keberatan_informasi.feature) · [Arsip publik](features/data_permohonan_informasi.feature) |
| Admin    | [Autentikasi](features/autentikasi_admin.feature) · [Dasbor](features/dashboard.feature) · [Pemrosesan permohonan](features/pemrosesan_permohonan.feature)       |

Periksa juga validasi berkas dan perlindungan data pribadi dalam arsip publik.
