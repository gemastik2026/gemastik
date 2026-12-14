# E03-platform-name-conflict

URL: http://localhost:3000/platform/mcp

```yaml
- region "Notifications alt+T"
- dialog "Tambah koneksi MCP":
  - heading "Tambah koneksi MCP" [level=2]
  - paragraph: Daftarkan endpoint MCP dan simpan kredensial secara write-only.
  - text: Pemilik resource
  - combobox "Pemilik resource":
    - option "Pilih pemilik koneksi" [disabled]
    - option "Platform"
    - option "DPMPTSP · Aktif"
    - option "Dukcapil · Aktif" [selected]
    - option "PPID · Aktif"
  - text: Pilih instansi pemilik atau Platform untuk utilitas platform. Pilihan ini tidak dapat diubah lewat formulir edit.
  - group:
    - text: Nama koneksi
    - textbox "Nama koneksi": qa-1409-x7-a
  - group:
    - text: Endpoint
    - textbox "Endpoint":
      - /placeholder: https://mcp.example.go.id/mcp
      - text: http://host.docker.internal:9102/mcp
  - group:
    - text: Autentikasi
    - combobox "Autentikasi": none
  - group:
    - switch "Mode adapter referensi loopback"
    - text: Mode adapter referensi loopback
  - alert: Nama koneksi sudah dipakai pada pemilik ini.
  - button "Simpan koneksi"
  - button "Close"
```
