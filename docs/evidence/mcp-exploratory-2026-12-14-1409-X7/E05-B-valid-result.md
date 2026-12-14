# E05-B-valid-result

URL: http://localhost:3000/workspace/dukcapil/mcp/9945adc5-ecdb-4a39-9a7b-724b9cda5c86

```yaml
- region "Notifications alt+T"
- dialog "Uji tool fixture.status":
  - heading "Uji tool fixture.status" [level=2]
  - paragraph: Jalankan tool dengan JSON yang akan divalidasi sebelum dikirim.
  - text: Diizinkan
  - group:
    - text: Input JSON
    - textbox "Input JSON": "{ \"query\": \"uji-B\" }"
  - strong: "Status: success"
  - text: "Latensi: 340.3 ms"
  - heading "Input tersanitasi" [level=3]
  - text: "{ \"query\": \"uji-B\" }"
  - heading "Output tersanitasi" [level=3]
  - text: "{ \"content\": [ { \"type\": \"text\", \"text\": \"{\\\"server\\\":\\\"B\\\",\\\"status\\\":\\\"contoh\\\",\\\"query\\\":\\\"uji-B\\\"}\" } ] }"
  - button "Jalankan pengujian" [disabled]
  - button "Close"
```
