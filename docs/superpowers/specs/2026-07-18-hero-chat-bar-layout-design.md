# Desain Tata Letak Chat Bar Hero

## Tujuan

Menempatkan chat bar Gov-Agent tepat di bawah tulisan “PEMKAB BOJONEGORO” dan memperpendek tampilannya agar menyatu dengan identitas utama pada hero.

## Perubahan Tata Letak

- Chat bar dipindahkan dari section terpisah setelah hero ke dalam blok identitas hero.
- Urutan konten hero menjadi logo, teks sambutan, judul “PEMKAB BOJONEGORO”, lalu chat bar.
- Lebar maksimum chat bar pada layar besar adalah 640px dan posisinya rata tengah.
- Pada layar sempit, chat bar tetap mengikuti lebar area aman hero tanpa menimbulkan overflow horizontal.
- Jarak vertikal setelah judul dibuat cukup untuk memisahkan identitas institusi dari kontrol interaktif tanpa terasa sebagai section baru.

## Perilaku dan Aksesibilitas

Perubahan hanya memengaruhi tata letak. Label aksesibel, referensi elemen, interaksi membuka dialog Gov-Agent, pemulihan fokus, dan pemicu floating agent tetap menggunakan perilaku yang sudah ada.

## Pengujian

- Tes komponen memastikan chat bar berada di dalam hero dan muncul setelah judul utama.
- Tes yang sudah ada tetap memastikan chat bar membuka dialog Gov-Agent.
- Pemeriksaan responsif memastikan lebar maksimum 640px pada desktop dan lebar fleksibel pada mobile.

## Di Luar Ruang Lingkup

Perubahan ini tidak mengubah desain dialog, isi percakapan, ikon, teks placeholder, layanan populer, atau perilaku floating agent.
