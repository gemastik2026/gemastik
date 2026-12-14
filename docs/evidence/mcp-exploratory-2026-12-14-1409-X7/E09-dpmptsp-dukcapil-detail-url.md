# E09-dpmptsp-dukcapil-detail-url

URL: http://localhost:3000/login?error=workspace-blocked

```yaml
- main:
  - text: Masuk ke Gov-Agent Gunakan akun administrator Anda.
  - alert: Akses ditolak Akun ini tidak memiliki akses ke halaman tersebut.
  - group:
    - text: Email
    - textbox "Email"
  - group:
    - text: Password
    - textbox "Password"
  - button "Masuk"
- region "Notifications alt+T"
```
