# Full-stack runtime control design

## Tujuan

Menyediakan satu antarmuka operasional yang sederhana untuk menjalankan dan menghentikan seluruh proses pengembangan lokal yang memakai Supabase hosted: aplikasi Next.js, knowledge worker, adapter PPID, dan tunnel SSH ke Ollama.

## Antarmuka

Dua entry point dengan perilaku yang setara akan ditambahkan:

- `scripts/fullstack` untuk Bash di Linux dan macOS.
- `scripts/fullstack.ps1` untuk PowerShell di Windows.

Keduanya menerima perintah berikut:

- `start` — memvalidasi prasyarat dan konfigurasi Supabase hosted, lalu menjalankan seluruh proses lokal.
- `stop` — menghentikan hanya proses lokal yang dicatat oleh skrip.
- `restart` — menjalankan `stop`, lalu `start`.
- `status` — melaporkan status setiap layanan yang dikelola.
- `logs [service]` — menampilkan log gabungan atau log satu layanan: `web`, `worker`, `ppid`, atau `ollama`.

## Layanan dan urutan hidup

1. Skrip memastikan `npm` dan `ssh` tersedia; skrip juga memastikan `.env.local` ada serta `NEXT_PUBLIC_SUPABASE_URL` berisi URL HTTPS hosted. Jika prasyarat tidak terpenuhi, perintah gagal sebelum memulai layanan apa pun.
2. Skrip tidak menjalankan Supabase CLI maupun layanan database lokal. URL dan kredensial Supabase hosted tetap berasal dari `.env.local` yang sudah ada.
3. Skrip memulai proses background berikut, masing-masing dengan stdout dan stderr diarahkan ke log sendiri:
   - `npm run dev` (web Next.js),
   - `npm run worker:knowledge`,
   - `npm run adapter:ppid`,
   - `npm run tunnel:ollama`.
4. Setelah proses dimulai, skrip mencatat PID yang valid dan menampilkan lokasi log serta URL aplikasi. Tunnel Ollama memakai konfigurasi host dan port yang sudah dipakai `scripts/ollama-tunnel.sh`.

Skrip tidak mengubah nilai `.env.local`, port layanan, konfigurasi Supabase, maupun state Supabase hosted.

## Pencatatan runtime dan penghentian aman

Direktori `.data/runtime/` menjadi state runtime yang tidak dilacak Git. Setiap layanan background memiliki berkas PID dan berkas log terpisah.

Saat `start`, skrip membaca PID yang ada dan memeriksa apakah proses tersebut masih hidup. Jika stack sudah aktif, skrip tidak menduplikasi proses dan mengarahkan operator memakai `status`, `logs`, atau `restart`.

Saat `stop`, skrip hanya menghentikan PID yang tercatat dan yang masih cocok dengan proses yang diharapkan. PID basi dibersihkan tanpa membunuh proses lain. Kegagalan menghentikan satu layanan tidak mencegah usaha penghentian layanan berikutnya, tetapi menghasilkan status gagal di akhir. Supabase hosted tidak disentuh.

## Kesetaraan Bash dan PowerShell

Kedua skrip menggunakan nama perintah, nama layanan, struktur direktori state, dan format hasil yang sepadan. Perbedaan dibatasi pada mekanisme native platform:

- Bash memakai background process, PID, `kill`, dan `trap`.
- PowerShell memakai `Start-Process`, objek/properti proses, `Stop-Process`, dan penanganan error PowerShell.

Skrip PowerShell dapat dijalankan dengan `powershell -ExecutionPolicy Bypass -File .\\scripts\\fullstack.ps1 start` bila execution policy lokal memblokir skrip unsigned. Skrip tidak mengubah execution policy pengguna.

## Penanganan kesalahan

- Ketika `.env.local` atau executable wajib tidak ada, tampilkan instruksi perbaikan yang spesifik lalu berhenti.
- Bila URL Supabase tidak HTTPS atau belum dikonfigurasi, jangan memulai proses aplikasi.
- Bila salah satu proses background gagal dibuat, hentikan layanan yang sudah dimulai dalam invokasi tersebut dan tampilkan lokasi log yang relevan.
- Bila salah satu proses keluar setelah start, `status` menandainya tidak aktif dan `logs` tetap dapat digunakan untuk diagnosis.

## Verifikasi

- Tambahkan pengujian kontrak yang memeriksa keberadaan kedua skrip, perintah yang didukung, layanan lokal yang dicakup, validasi URL Supabase hosted, dan lokasi state runtime.
- Jalankan pengujian unit yang baru serta pemeriksaan tipe dan lint pada kode proyek yang terdampak.
- Uji parsing/sintaks Bash dengan `bash -n scripts/fullstack` dan PowerShell dengan parser PowerShell bila executable tersedia.

## Di luar lingkup

- Mengontainerisasi stack dengan Docker Compose.
- Mengelola deployment, database lokal, atau proses Supabase hosted.
- Membuat, mengubah, atau menghapus data Supabase.
- Mengatur kredensial SSH atau mengubah `.env.local`.
