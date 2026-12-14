# E09-dpmptsp-endpoint-conflict

URL: http://localhost:3000/workspace/dpmptsp/mcp

```yaml
- region "Notifications alt+T"
- dialog "Tambah koneksi MCP":
  - heading "Tambah koneksi MCP" [level=2]
  - paragraph: Daftarkan endpoint MCP dan simpan kredensial secara write-only.
  - paragraph: Instansi
  - paragraph: DPMPTSP
  - paragraph: Pemilik koneksi dicatat otomatis dari keanggotaan aktif Anda pada instansi ini.
  - group:
    - text: Nama koneksi
    - textbox "Nama koneksi": QA-1409-X7-C
  - group:
    - text: Endpoint
    - textbox "Endpoint":
      - /placeholder: https://mcp.example.go.id/mcp
      - text: http://host.docker.internal:9101/mcp
  - group:
    - text: Autentikasi
    - combobox "Autentikasi": none
  - group:
    - switch "Mode adapter referensi loopback"
    - text: Mode adapter referensi loopback
  - alert: Endpoint sudah terdaftar pada pemilik lain. Gunakan koneksi yang ada atau endpoint resmi berbeda.
  - button "Simpan koneksi"
  - button "Close"
```
