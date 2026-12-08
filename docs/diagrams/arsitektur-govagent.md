# Arsitektur GovAgent

Draf berdasarkan implementasi Gemastik. Diagram membedakan fungsi platform,
layanan AI privat, dan sistem yang dimiliki masing-masing instansi.

```mermaid
flowchart LR
  W[Warga] <--> P[Portal GovAgent<br/>Chat dan lampiran]

  subgraph PLATFORM[Platform GovAgent]
    API[Runtime Web dan API<br/>Next.js]
    AG[GovAgent tunggal<br/>OpenAI Agents SDK]
    SK[Service Skills<br/>Katalog, aktivasi, resource]
    KN[Layanan Pengetahuan<br/>knowledge_search dan sitasi]
    GATE[Validasi, Review dan<br/>Konfirmasi Warga]
    MCP[Klien Federasi MCP<br/>Discovery dan dispatch idempoten]
    WK[Worker Pengetahuan<br/>dan Scraping]
    WA[Worker Lampiran]
    DB[(Supabase Platform<br/>Konfigurasi, Skills, percakapan,<br/>audit, metadata, koneksi MCP terenkripsi)]
    ST[(Storage Platform<br/>Sumber pengetahuan dan<br/>lampiran terenkripsi)]
    TS[Koneksi Privat AI<br/>Tailscale]
    API <--> AG
    AG <--> SK
    SK <--> DB
    AG <--> DB
    AG -->|Informasi| KN
    AG -->|Tool baca dan validasi| MCP
    AG -->|Transaksi| GATE
    GATE -->|Mutasi setelah konfirmasi| MCP
    AG -->|Inferensi lokal| TS
    KN -->|Retrieval| TS
    WK -->|Scrape dan indexing| TS
    WA -->|Parse dokumen| TS
    WK <--> DB
    WK <--> ST
    WA <--> DB
    WA <--> ST
    API <--> ST
  end

  P <-->|HTTPS, respons dan sitasi| API
  GATE <-->|Review dan konfirmasi| P

  subgraph AI[AI Plane — Server AI Privat]
    OL[Ollama<br/>Inferensi lokal]
    LR[LightRAG Adapter<br/>Retrieval, indexing dan parsing]
    MN[MinerU<br/>Parser dokumen]
    IDX[(Indeks Pengetahuan<br/>PostgreSQL, pgvector dan graph)]
    FC[Firecrawl<br/>Scraping sumber resmi]
    LR --> OL
    LR --> MN
    LR <--> IDX
  end
  TS --> OL
  TS --> LR
  TS --> FC
  FC --> SRC[Sumber resmi<br/>Web dan dokumen]

  subgraph PPID[Sistem PPID — Milik Instansi]
    PM[MCP Server PPID] -->|API privat dan token integrasi| PA[API Internal PPID]
    PA <--> PD[(Data Resmi PPID)]
    PU[Workspace Petugas] --> PA
  end
  subgraph DUK[Sistem Dukcapil — Milik Instansi]
    DM[MCP Server Dukcapil] -->|API privat dan token integrasi| DA[API Internal Dukcapil]
    DA <--> DD[(Data Dukcapil)]
    DU[Workspace Petugas] --> DA
  end
  subgraph DPM[Sistem DPMPTSP — Milik Instansi]
    TM[MCP Server DPMPTSP] -->|API privat dan token integrasi| TA[API Internal DPMPTSP]
    TA <--> TD[(Data DPMPTSP)]
    TU[Workspace Petugas] --> TA
  end
  MCP <-->|HTTPS /mcp dan Bearer| PM
  MCP <-->|HTTPS /mcp dan Bearer| DM
  MCP <-->|HTTPS /mcp dan Bearer| TM

  classDef platform fill:#dbeafe,stroke:#2563eb,color:#0f172a;
  classDef ai fill:#dcfce7,stroke:#16a34a,color:#0f172a;
  classDef institution fill:#ffedd5,stroke:#ea580c,color:#0f172a;
  class API,AG,SK,KN,GATE,MCP,WK,WA,DB,ST,TS platform;
  class OL,LR,MN,IDX,FC ai;
  class PM,PA,PD,PU,DM,DA,DD,DU,TM,TA,TD,TU institution;
```

- Jalur informasi mengambil bukti melalui LightRAG dan menyajikan sitasi kepada warga.
- Jalur transaksi memakai Service Skills dan tool validasi instansi. Mutasi
  dikirim melalui MCP setelah review dan konfirmasi warga.
- Platform hanya mengakses instansi melalui MCP. Data resmi, keputusan, status,
  dan nomor registrasi tetap dimiliki instansi.
- Agen, gerbang transaksi, layanan pengetahuan, dan klien MCP merupakan fungsi
  runtime platform; kotak diagram tidak selalu berarti layanan terpisah.
- Database PPID dan platform dapat memakai proyek Supabase yang sama dengan
  schema dan hak akses terpisah. Kotak data menunjukkan batas kepemilikan.
- Dukcapil dan DPMPTSP dalam repo menggunakan data sintetis untuk demonstrasi.

Sumber implementasi:

- [README monorepo](../../README.md)
- [Platform](../../systems/platform/README.md)
- [Runbook GovAgent](../operations/agents-sdk-gov-agent.md)
- [Operasi AI Plane](../operations/lightrag-ai-plane.md)
- [Dukcapil](../../systems/dukcapil/README.md)
- [DPMPTSP](../../systems/dpmptsp/README.md)
