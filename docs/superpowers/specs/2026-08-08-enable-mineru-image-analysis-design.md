# Enable MinerU Image Analysis

## Goal

Enable image analysis in the active MinerU document pipeline so supported PDFs,
images, and office documents can send visual content to the configured MinerU
VLM path, while preserving the existing table, formula, and LightRAG VLM
settings.

## Current behavior

The AI plane uses MinerU through `hybrid-http-client` with high effort,
table/formula parsing enabled, and `MINERU_LOCAL_IMAGE_ANALYSIS=false`.
`VLM_PROCESS_ENABLE=true` already enables the separate LightRAG VLM pass.
HTML scraping remains a crawler/HTML extraction path and does not call MinerU.

## Design

Set `MINERU_LOCAL_IMAGE_ANALYSIS=true` in the AI-plane compose configuration and
example environment. Keep the existing internal MinerU endpoint and
`MINERU_LOCAL_SERVER_URL` unchanged so the MinerU service can use the dedicated
MinerU VLM inference endpoint. Add a configuration regression test that asserts
the runtime setting is true and that the pipeline hash records image analysis
as enabled.

After the code change, rebuild and restart the AI-plane services, verify the
readiness response exposes the enabled profile, and run a supported image/PDF
parse smoke test. The existing HTML scrape source is not re-scraped as part of
this configuration change.

## Acceptance criteria

- The checked-in compose configuration sets `MINERU_LOCAL_IMAGE_ANALYSIS` to
  `true`.
- The configuration test fails before the change and passes after it.
- AI-plane readiness reports a healthy MinerU service and the enabled image
  analysis profile.
- A supported visual document reaches a completed parse without changing the
  existing table/formula or LightRAG VLM configuration.
- Existing AI-plane tests and type/lint checks remain green.
