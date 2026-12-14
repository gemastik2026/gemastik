# E05-A-valid-result

URL: http://localhost:3000/workspace/dukcapil/mcp/7a87f47f-49e3-4eb0-a7f7-3c5e818ee55e

```yaml
- region "Notifications alt+T"
- dialog "Uji tool fixture.status":
  - heading "Uji tool fixture.status" [level=2]
  - paragraph: Jalankan tool dengan JSON yang akan divalidasi sebelum dikirim.
  - text: Diizinkan
  - group:
    - text: Input JSON
    - textbox "Input JSON": "{ \"query\": \"uji-A\" }"
  - strong: "Status: success"
  - text: "Latensi: 369.4 ms"
  - heading "Input tersanitasi" [level=3]
  - text: "{ \"query\": \"uji-A\" }"
  - heading "Output tersanitasi" [level=3]
  - text: "{ \"content\": [ { \"type\": \"text\", \"text\": \"{\\\"server\\\":\\\"A\\\",\\\"status\\\":\\\"contoh\\\",\\\"query\\\":\\\"uji-A\\\"}\" } ] }"
  - button "Jalankan pengujian" [disabled]
  - button "Close"
```
