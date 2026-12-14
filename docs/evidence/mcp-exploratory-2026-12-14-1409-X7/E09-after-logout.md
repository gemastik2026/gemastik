# E09-after-logout

URL: http://localhost:3000/login?logout=success

```yaml
- main:
  - text: Masuk ke Gov-Agent Gunakan akun administrator Anda.
  - group:
    - text: Email
    - textbox "Email"
  - group:
    - text: Password
    - textbox "Password"
  - button "Masuk"
- region "Notifications alt+T"
- alert
```
