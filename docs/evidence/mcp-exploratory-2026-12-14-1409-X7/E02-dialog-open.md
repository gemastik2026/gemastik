# E02-dialog-open

URL: http://localhost:3000/workspace/dukcapil/mcp

```yaml
- region "Notifications alt+T"
- dialog "Tambah koneksi MCP":
  - heading "Tambah koneksi MCP" [level=2]
  - paragraph: Daftarkan endpoint MCP dan simpan kredensial secara write-only.
  - paragraph: Instansi
  - paragraph: Dukcapil
  - paragraph: Pemilik koneksi dicatat otomatis dari keanggotaan aktif Anda pada instansi ini.
  - group:
    - text: Nama koneksi
    - textbox "Nama koneksi"
  - group:
    - text: Endpoint
    - textbox "Endpoint":
      - /placeholder: https://mcp.example.go.id/mcp
  - group:
    - text: Autentikasi
    - combobox "Autentikasi": none
  - group:
    - switch "Mode adapter referensi loopback"
    - text: Mode adapter referensi loopback
  - button "Simpan koneksi"
  - button "Close"
```
