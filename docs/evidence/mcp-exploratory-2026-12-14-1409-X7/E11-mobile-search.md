# E11-mobile-search

URL: http://localhost:3000/workspace/dukcapil/mcp?search=QA-1409&health=

```yaml
- link "Lewati ke konten utama":
  - /url: "#management-content"
- main:
  - button "Buka navigasi": Toggle Sidebar
  - img "Logo Dukcapil"
  - strong: Dukcapil
  - button "Bantuan"
  - button "Menu akun Admin Dukcapil"
  - heading "Integrasi MCP" [level=1]
  - paragraph: Hubungkan layanan, temukan tool, petakan ke skill, dan uji secara transparan.
  - button "Tambah koneksi"
  - navigation "Navigasi Integrasi MCP":
    - link "Koneksi":
      - /url: /workspace/dukcapil/mcp
    - link "Katalog Skill":
      - /url: /workspace/dukcapil/skills
  - search:
    - text: Cari koneksi
    - textbox "Cari koneksi": QA-1409
    - text: Status
    - combobox "Status":
      - option "Semua" [selected]
      - option "Sehat"
      - option "Bermasalah"
      - option "Tidak pasti"
    - button "Terapkan"
  - paragraph: Menampilkan 2 dari 2 koneksi.
  - region "Koneksi MCP":
    - text: QA-1409-X7-A Sehat
    - paragraph: http://host.docker.internal:9101/mcp
    - paragraph: Dukcapil · Aktif
    - paragraph: 1/1 tool · 1/1 skill
    - paragraph: Terbit r4
    - paragraph: 14 Des 2026, 21.48
    - link "Kelola":
      - /url: /workspace/dukcapil/mcp/7a87f47f-49e3-4eb0-a7f7-3c5e818ee55e
    - text: QA-1409-X7-B Sehat
    - paragraph: http://host.docker.internal:9102/mcp
    - paragraph: Dukcapil · Aktif
    - paragraph: 1/1 tool · 1/1 skill
    - paragraph: Terbit r5
    - paragraph: 14 Des 2026, 21.24
    - link "Kelola":
      - /url: /workspace/dukcapil/mcp/9945adc5-ecdb-4a39-9a7b-724b9cda5c86
- region "Notifications alt+T"
- alert
```
