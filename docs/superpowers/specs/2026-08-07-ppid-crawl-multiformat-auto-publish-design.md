# PPID Crawl Multi-format dan Auto-publish

**Date:** 2026-08-07

**Status:** Approved for implementation

## Goal

Memakai halaman Scrape Jobs yang sudah ada sebagai entry point untuk Crawl
halaman daftar dokumen PPID Kabupaten Bojonegoro, menemukan seluruh pagination
dan link `/dokumen/.../download`, memproses dokumen PDF, DOCX, XLSX, PPTX,
TXT/Markdown, dan HTML, lalu membuat setiap hasil berhasil terindeks dan
langsung dipublish ke Knowledgebase.

## Scope

### In scope

- Operation `crawl` pada halaman Scraping PPID yang sudah ada.
- Traversal pagination berbasis query, termasuk `?page=2` dan `?page=3`.
- Scope same-host yang mempertahankan path crawl biasa dan mengizinkan link
  dokumen PPID dari `/dokumen-publik` ke `/dokumen/.../download`.
- Discovery link dipaksa tersedia pada Crawl sehingga format file yang tidak
  dapat dibaca Firecrawl tetap bisa diproses melalui fetcher asset.
- Validasi final URL, DNS publik, redirect, content type, magic bytes, dan
  batas ukuran dokumen.
- Parser LightRAG/MinerU untuk format binary yang disetujui.
- Normalisasi hasil menjadi Markdown untuk artefak Knowledgebase yang sudah
  dipakai pipeline web scrape.
- Auto-publish setelah indexing berhasil menggunakan publication queue yang
  sudah ada.
- Deduplication berbasis URL kanonis dan checksum.
- Partial failure: satu dokumen gagal tidak menggagalkan dokumen lain; job
  menyimpan hitungan dan kode kegagalan aman.

### Out of scope

- `.doc`, `.xls`, `.ppt`, ODT, ODS, ZIP, dan format legacy/arsip lain.
- Scheduler atau sinkronisasi berkala.
- Crawl domain eksternal atau private/authenticated documents.
- Perubahan pada kontrak media type LightRAG yang sudah ada.

## Architecture

Halaman `FirecrawlPlayground` tetap membuat satu `crawl` job. Opsi Crawl
menyimpan `autoPublish: true` sebagai kebijakan job, sementara request options
tetap dipurge setelah pekerjaan terminal.

Worker menjalankan dua jalur akuisisi:

1. Firecrawl Crawl memproses halaman daftar dan pagination. `links` selalu
   diminta agar link unduhan terlihat walaupun administrator tidak memilih
   format tambahan itu.
2. Untuk link yang cocok dengan path dokumen PPID, worker melakukan fetch
   langsung dengan validasi public URL dan content type. PDF yang sudah berhasil
   diproses Firecrawl tetap memakai hasil Firecrawl; asset yang gagal/ tidak
   dapat diparse Firecrawl dipulihkan melalui fetch langsung.

Asset binary yang berhasil diambil dikirim ke LightRAG Parse API dengan
workspace dan parse key deterministik. Markdown hasil parser kemudian masuk ke
jalur `persistAcquiredDocument` yang sama dengan hasil Firecrawl, sehingga
normalisasi, penyimpanan artefak, checksum, indexing, dan citation metadata
tetap satu kontrak.

Setelah RPC completion indexing membuat `knowledge_source` dan revision yang
terindeks, RPC tersebut memeriksa `autoPublish` pada job options dan membuat
publication job idempotent untuk revision yang sama. `knowledge-worker` yang
sudah ada menyelesaikan publication ke serving scope.

## Data flow

```text
Scrape Jobs UI
    -> create_web_scrape_job(operation=crawl, options.autoPublish=true)
    -> scraping-worker claims attempt
    -> Firecrawl Crawl: listing pages + pagination + links
    -> document URL scope check
    -> Firecrawl document OR direct asset fetch + LightRAG Parse
    -> markdown normalization + web_scrape result/artifact
    -> auto indexing queue
    -> LightRAG isolated index
    -> complete_web_scrape_result_index
    -> idempotent knowledge publication job
    -> knowledge-worker serving publication
```

Listing pages are used for discovery and may be persisted only when they are
normal Crawl content; document download links are the Knowledge Items that
matter for the PPID import. Duplicate URLs/checksums converge through the
existing result uniqueness and source revision logic.

## Format handling

The approved media types are the existing LightRAG adapter set:

- `application/pdf`
- `application/vnd.openxmlformats-officedocument.wordprocessingml.document`
- `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
- `application/vnd.openxmlformats-officedocument.presentationml.presentation`
- `text/plain`, `text/markdown`, `text/html`

The fetcher validates the response MIME and magic bytes before parsing. Office
containers are rejected when the parser reports unsafe active content or an
unsupported document. The parser's Markdown artifact is checksum-verified
before storage and indexing.

## Security and failure behavior

- Source URLs and redirect hops remain subject to existing HTTP(S), DNS, public
  address, host allowlist, and no-credentials policies.
- Crawl candidates are restricted to the source host and an explicit PPID
  document path exception; this does not widen external-domain crawling.
- Query parameters are preserved for pagination, while tracking parameters are
  still removed by canonicalization.
- A document exceeding the existing bounded asset size or timeout fails with a
  safe item code.
- Firecrawl or parser transient failures remain retryable; invalid media,
  unsafe Office content, and malformed bytes are terminal item failures.
- Auto-publish is idempotent and only requested after a verified indexed
  revision exists. Publication failure leaves the publication job available
  for the existing reconciliation/retry path.

## Verification

- Unit tests for PPID document path scope, pagination-preserving canonical URLs,
  asset MIME/magic validation, parser fallback, and auto-publish detection.
- Existing Crawl/pipeline tests updated to prove document links outside the
  listing path are accepted only under the narrow rule.
- Integration tests for the parse fallback and publication enqueue boundary.
- Typecheck and lint for the platform web workspace.
- Local Firecrawl fixture/E2E proving a Crawl job can acquire a PDF and an
  Office document, index both, and enqueue publication without manual review.
- Existing repository verification remains green except for documented
  baseline failures.
