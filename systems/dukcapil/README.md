# Sistem Dukcapil Bojonegoro — MVP

MVP ini memakai data sintetis untuk tiga alur prioritas: Akta Kelahiran,
KTP Elektronik, dan Pindah Domisili. Validasi bisnis berada di API/MCP Dukcapil;
Platform hanya menyimpan URL MCP dan credential MCP terenkripsi.

Status layanan yang didukung: `submitted`, `under_review`, `approved`, dan
`rejected`. Tidak ada koneksi ke SIAK produksi.
