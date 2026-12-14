# E05-B-after-A-disabled

URL: http://localhost:3000/workspace/dukcapil/mcp/9945adc5-ecdb-4a39-9a7b-724b9cda5c86

```yaml
- region "Notifications alt+T"
- dialog "Uji tool fixture.status":
  - heading "Uji tool fixture.status" [level=2]
  - paragraph: Jalankan tool dengan JSON yang akan divalidasi sebelum dikirim.
  - text: Diizinkan
  - group:
    - text: Input JSON
    - textbox "Input JSON": "{ \"query\": \"uji-B-after-A-disabled\" }"
  - strong: "Status: success"
  - text: "Latensi: 261 ms"
  - heading "Input tersanitasi" [level=3]
  - text: "{ \"query\": \"uji-B-after-A-disabled\" }"
  - heading "Output tersanitasi" [level=3]
  - text: "{ \"content\": [ { \"type\": \"text\", \"text\": \"{\\\"server\\\":\\\"B\\\",\\\"status\\\":\\\"contoh\\\",\\\"query\\\":\\\"uji-B-after-A-disabled\\\"}\" } ] }"
  - button "Jalankan pengujian" [disabled]
  - button "Close"
```
