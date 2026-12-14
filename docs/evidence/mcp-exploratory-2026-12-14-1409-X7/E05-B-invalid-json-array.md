# E05-B-invalid-json-array

URL: http://localhost:3000/workspace/dukcapil/mcp/9945adc5-ecdb-4a39-9a7b-724b9cda5c86

```yaml
- region "Notifications alt+T"
- dialog "Uji tool fixture.status":
  - heading "Uji tool fixture.status" [level=2]
  - paragraph: Jalankan tool dengan JSON yang akan divalidasi sebelum dikirim.
  - text: Diizinkan
  - group:
    - text: Input JSON
    - textbox "Input JSON" [invalid]: "[]"
    - alert: Input JSON harus berupa objek.
  - button "Jalankan pengujian"
  - button "Close"
```
