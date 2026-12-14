# E01-platform-filter-platform

URL: http://localhost:3000/platform/mcp?search=&owner=platform&health=

```yaml
- link "Lewati ke konten utama":
  - /url: "#management-content"
- link "Gov-Agent Platform":
  - /url: /platform
  - strong: Gov-Agent
  - text: Platform
- text: Manajemen
- navigation "Navigasi platform":
  - list:
    - listitem:
      - link "Ringkasan":
        - /url: /platform
    - listitem:
      - link "Instansi":
        - /url: /platform/institutions
    - listitem:
      - link "Skills":
        - /url: /platform/skills
    - listitem:
      - link "Knowledge":
        - /url: /platform/knowledge
    - listitem:
      - link "Integrasi MCP":
        - /url: /platform/mcp
    - listitem:
      - link "Audit":
        - /url: /platform/audit
    - listitem:
      - link "Kesehatan":
        - /url: /platform/health
- main:
  - button "Buka navigasi": Toggle Sidebar
  - navigation "Breadcrumb":
    - list:
      - listitem:
        - link "Ringkasan":
          - /url: /platform
      - listitem:
        - link "Integrasi MCP" [disabled]
  - button "Bantuan"
  - button "Menu akun Platform Admin": Platform Admin
  - heading "Integrasi MCP" [level=1]
  - paragraph: Hubungkan layanan, temukan tool, petakan ke skill, dan uji secara transparan.
  - button "Tambah koneksi"
  - status:
    - paragraph: Pencarian tidak cocok
    - paragraph: Coba ubah kata kunci pencarian atau atur ulang filter.
- region "Notifications alt+T"
- alert
```
