import path from "node:path";

export const TEST_TLS_KEY_BODY =
  [
    "MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIB",
    "AQC0odOsZGDVqj/rIlZJHgmbEjtbsVmuzOC8lAEhuqtqJUXe",
    "GrnJuIsCoA1M54GNoRB3ya7zy24sJmH5Lr9OjVqm0DIDlGq4",
    "s/9IXNqpjV8luOzPI9RgaSnGV0W1lAprmVrbDO3KkkB5QoJC",
    "ZuJMFSXeTzNEWjL+azANORtIo6eJcFxbnHnEEU4vB0DOzWWO",
    "aJmAra0k4ro/tq9bHS5RiQ7LlCmInJmyTTKwLm/YqCslMKjW",
    "z6EhaJ6F+UYxWHyJKMOZLykNm1lKEAjfReybdUmRUdMikcfj",
    "dLqiCJnEyp61xD6CQ02pBQjPjWhKddYGHiez3nZ6a4FxVwAV",
    "wCXLTl7RAgMBAAECggEAUUFOwAjziooocLSkjgWmGozsCMZR",
    "6pEdM5d8ntijDX+w20W4d6a9WbP357VokPZ4OvqN6fuEFvY5",
    "Mme2BTcPJWUYaoXUMDxARSQH9Se0OnrihBfBDJGiCifuIs1y",
    "lo6I0WsSeQKrYCDsCcTQXZtRypxkGoZc1BgRqJEc1eNQlUEl",
    "wtVwclfLTVTjM6+/dEB0UVY7hJsb5TRuuvkXyuhRQaATF93K",
    "W4jR/Q0QEQ0s1DopCB4MSMUdhMnqFfaDrhfze7+2CKlC8wtB",
    "suERKp7WWRqp7W0fUMplpmjzgq6R58qEHpfkGT8fiTQ5/CWn",
    "x2L86ba1RERWDcS3nA7ezXqOBQKBgQDXb93z0qCw7abfJwNg",
    "NaeSYO/z09Qxi/jwRE4W+xt0Bjz3DDUcyhpyaSE1a/fM8A82",
    "bUAIsAUbIiDYHp1I8D0KTf3vAB6lp30/AtN+CqTeKNTwrIz2",
    "f1puIbS06Xh/EQv5LtHe4wNnhtxSSHMZiZUmHzJeR7Ym3Z5a",
    "eNV9p7FpxwKBgQDWpFreRjB4zzQSxNy06TA97YB/VEgXy7ay",
    "Khi/RNoGrFrqjUcEpUXDdyzuTbH5ugGuIq0kY4SCHUdxEe+T",
    "QAoBzdWx/JzGAb5QEHjkXpsTpNjeiQbVsuZbz+PTHFezuJWJ",
    "j3a5QoSbJE9ICg4GihwPRMT5HHS16yHIv6NUzMqypwKBgQCP",
    "HuAipODf6WGcifxyI/LpCcEfCLDFIaoFZDtEhRld4O8LaG64",
    "a4NaUoEfTlTXLvvMOpP5sYYS2n9bVCtFU2QZvmpeJoQ1pKlN",
    "/QCnkUap2BJuuRMEhuJ6m6XDMf882wRLTFFccw/F7Q/dEgh1",
    "BLOzGbKKc7WM6FnU3MVnrsnr7QKBgQCyaMaG/vyHTmNQPoXd",
    "cf6BWwp1y85oyRFAojETut0mstiXIXsoZ1/HiyWzpq0KkAuZ",
    "fIVCO94GcOPTHj9uu8oVmcvIN9rv0r8nuali2Sg5ecoxnuAp",
    "fJxxMCmEboiPgBv7zV23u4yRj+q+TG1ADkgogNbg4UA5fgoE",
    "3RWcBOVu/QKBgQC7skg0DUe8bS9ERlpPJvASS7NNmMSIaz43",
    "yuvD5sRRGPa8sy3JvMY+sdVcXywB7Cw6/9y8a5x5sHFpKNVG",
    "SooqzUbtXSHSyPrrrt/C1CWtK6wNIumNCok4lkMME/5xQO8/",
    "Ms0CuW4sTLgIrPZYQ4+mqmkeVg7CapFF4bu8xsoFGw=="
  ].join("");
export const TEST_TLS_CERT_BODY =
  [
    "MIIDPTCCAiWgAwIBAgIUMohIq8rdHtYaKNJHUl+pi9jOX8ww",
    "DQYJKoZIhvcNAQELBQAwHjEcMBoGA1UEAwwTKi5wcmV2aWV3",
    "LmxvY2FsaG9zdDAeFw0yNjEyMzEwNTAxNDdaFw0zNjEyMjgw",
    "NTAxNDdaMB4xHDAaBgNVBAMMEyoucHJldmlldy5sb2NhbGhv",
    "c3QwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQC0",
    "odOsZGDVqj/rIlZJHgmbEjtbsVmuzOC8lAEhuqtqJUXeGrnJ",
    "uIsCoA1M54GNoRB3ya7zy24sJmH5Lr9OjVqm0DIDlGq4s/9I",
    "XNqpjV8luOzPI9RgaSnGV0W1lAprmVrbDO3KkkB5QoJCZuJM",
    "FSXeTzNEWjL+azANORtIo6eJcFxbnHnEEU4vB0DOzWWOaJmA",
    "ra0k4ro/tq9bHS5RiQ7LlCmInJmyTTKwLm/YqCslMKjWz6Eh",
    "aJ6F+UYxWHyJKMOZLykNm1lKEAjfReybdUmRUdMikcfjdLqi",
    "CJnEyp61xD6CQ02pBQjPjWhKddYGHiez3nZ6a4FxVwAVwCXL",
    "Tl7RAgMBAAGjczBxMB0GA1UdDgQWBBT+066nTlW9w2AIAX/k",
    "nfcZjp0+6zAfBgNVHSMEGDAWgBT+066nTlW9w2AIAX/knfcZ",
    "jp0+6zAPBgNVHRMBAf8EBTADAQH/MB4GA1UdEQQXMBWCEyou",
    "cHJldmlldy5sb2NhbGhvc3QwDQYJKoZIhvcNAQELBQADggEB",
    "AB4IX6wq5r4PxEPFdb316Z1pNBH8H5WLpQqyEPof34JkrU1e",
    "Si2fm1tx2yUXrB2qmmaVAQvcFgN5oPzusJOJ9cE3HAO+qso1",
    "WppV5s81EpDZ7HV40Pc9KEoczdgqxp243jkP1LZdwWehwdpH",
    "FCDrZdT4ADcaU9rUDhG3n6NNlExm5GqgcWnjZbTL/iJ11Lzp",
    "VHwtckbtoe+bQqUa/RMmaOrQf1UncCphQ/V0WucAWkrkBdih",
    "7OAfN1rT2yCYFRKgryou1OiIDBi1OUYaZaGIxRTPfRRrFvQ7",
    "kY7RczwTZt5PJOb9c3kpFd5I8GwyJhkCjZZ1s+l0e3pFo11h",
    "Ek+IUpU="
  ].join("");

export function testTlsPem(label: string, body: string): string {
  const lines = body.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join("\n")}\n-----END ${label}-----\n`;
}

export function testSocketPath(root: string, name: string): string {
  if (process.platform === "win32") {
    return `\\\\.\\pipe\\gemastik-preview-${String(process.pid)}-${name}`;
  }
  return path.join(root, `${name}.sock`);
}
