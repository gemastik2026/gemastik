# E02-example-com-save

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
    - textbox "Nama koneksi": QA-1409-X7-A
  - group:
    - text: Endpoint
    - textbox "Endpoint":
      - /placeholder: https://mcp.example.go.id/mcp
      - text: http://example.com/bukan-mcp
  - group:
    - text: Autentikasi
    - combobox "Autentikasi": none
  - group:
    - switch "Mode adapter referensi loopback"
    - text: Mode adapter referensi loopback
  - button "Loading Menyimpan…" [disabled]:
    - status "Loading"
    - text: Menyimpan…
  - button "Close"
```
