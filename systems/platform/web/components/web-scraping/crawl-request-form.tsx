"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { CrawlOptions, ScrapeJobRequest } from "@/lib/web-scraping/job-schema";
import { MultiValueField } from "./multi-value-field";
import { ScrapeOptionsFields } from "./scrape-request-form";
import { t } from "@/lib/i18n";

export type CrawlRequestDraft = Extract<ScrapeJobRequest, { operation: "crawl" }>;

export type CrawlRequestFormProps = {
  value: CrawlRequestDraft;
  errors: Record<string, string[]>;
  disabled: boolean;
  onChange: (value: CrawlRequestDraft) => void;
};

const SITEMAP_MODES: Array<{ value: CrawlOptions["sitemap"]; label: string }> = [
  { value: "include", label: "Include" },
  { value: "skip", label: "Skip" },
  { value: "only", label: "Only" },
];

export function CrawlRequestForm({ value, errors, disabled, onChange }: CrawlRequestFormProps) {
  const fieldErrors = (key: string) => errors[`options.${key}`] ?? [];
  const sourceUrlErrors = (errors as Record<string, string[] | undefined>)["sourceUrl"] ?? [];
  const update = (options: CrawlOptions) => {
    onChange({ ...value, options });
  };

  return (
    <FieldSet disabled={disabled}>
      <FieldGroup className="gap-4">
        <Field data-invalid={Boolean(sourceUrlErrors.length)}>
          <FieldLabel htmlFor="crawl-source-url">{t("ui.base-url.1dbd61f5")}</FieldLabel>
          <Input
            id="crawl-source-url"
            value={value.sourceUrl}
            onChange={(event) => {
              onChange({ ...value, sourceUrl: event.currentTarget.value });
            }}
            aria-describedby="crawl-source-url-description"
          />
          <FieldDescription id="crawl-source-url-description">
            {t("ui.public-site-to-crawl-within-its-.85a61d00")}
          </FieldDescription>
          <FieldDescription>{t("ui.successful-crawl-documents-are-i.caa2d8c3")}</FieldDescription>
          <FieldError errors={sourceUrlErrors.map((message) => ({ message }))} />
        </Field>

        <MultiValueField
          id="crawl-include-paths"
          label="Include paths"
          addLabel="Add path"
          placeholder="/prefix"
          description="Path prefixes to include in the crawl."
          items={value.options.includePaths}
          errors={fieldErrors("includePaths")}
          disabled={disabled}
          onChange={(includePaths) => {
            update({ ...requiredValue(value.options), includePaths });
          }}
        />
        <MultiValueField
          id="crawl-exclude-paths"
          label="Exclude paths"
          addLabel="Add path"
          placeholder="/prefix"
          description="Path prefixes to exclude from the crawl."
          items={value.options.excludePaths}
          errors={fieldErrors("excludePaths")}
          disabled={disabled}
          onChange={(excludePaths) => {
            update({ ...requiredValue(value.options), excludePaths });
          }}
        />

        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={Boolean(fieldErrors("maxPathDepth").length)}>
            <FieldLabel htmlFor="crawl-path-depth">
              {t("ui.maximum-path-depth.203d5bbd")}
            </FieldLabel>
            <Input
              id="crawl-path-depth"
              type="number"
              min={0}
              max={10}
              value={value.options.maxPathDepth}
              onChange={(event) => {
                update({
                  ...requiredValue(value.options),
                  maxPathDepth: Number(event.currentTarget.value),
                });
              }}
            />
            <FieldError errors={fieldErrors("maxPathDepth").map((message) => ({ message }))} />
          </Field>
          <Field data-invalid={Boolean(fieldErrors("maxDiscoveryDepth").length)}>
            <FieldLabel htmlFor="crawl-discovery-depth">
              {t("ui.maximum-discovery-depth.091f928f")}
            </FieldLabel>
            <Input
              id="crawl-discovery-depth"
              type="number"
              min={0}
              max={10}
              value={value.options.maxDiscoveryDepth}
              onChange={(event) => {
                update({
                  ...requiredValue(value.options),
                  maxDiscoveryDepth: Number(event.currentTarget.value),
                });
              }}
            />
            <FieldError errors={fieldErrors("maxDiscoveryDepth").map((message) => ({ message }))} />
          </Field>
        </div>

        <Field data-invalid={Boolean(fieldErrors("limit").length)}>
          <FieldLabel htmlFor="crawl-limit">{t("ui.page-limit.2b5ea7f9")}</FieldLabel>
          <Input
            id="crawl-limit"
            type="number"
            min={1}
            max={1_000}
            value={value.options.limit}
            onChange={(event) => {
              update({ ...requiredValue(value.options), limit: Number(event.currentTarget.value) });
            }}
          />
          <FieldDescription>{t("ui.maximum-pages-to-crawl-from-1-to.0c3d377b")}</FieldDescription>
          <FieldError errors={fieldErrors("limit").map((message) => ({ message }))} />
        </Field>

        <Field data-invalid={Boolean(fieldErrors("sitemap").length)}>
          <FieldLabel>{t("ui.sitemap.84ec3e71")}</FieldLabel>
          <ToggleGroup
            role="radio"
            value={[value.options.sitemap]}
            onValueChange={(values) => {
              const next = values.find(
                (mode): mode is CrawlOptions["sitemap"] =>
                  mode === "include" || mode === "skip" || mode === "only",
              );
              if (next) update({ ...requiredValue(value.options), sitemap: next });
            }}
          >
            {SITEMAP_MODES.map((mode) => (
              <ToggleGroupItem key={mode.value} value={mode.value}>
                {mode.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldError errors={fieldErrors("sitemap").map((message) => ({ message }))} />
        </Field>

        <Field orientation="horizontal">
          <Switch
            id="crawl-ignore-query"
            checked={value.options.ignoreQueryParameters}
            onCheckedChange={(checked) => {
              update({ ...requiredValue(value.options), ignoreQueryParameters: checked });
            }}
          />
          <FieldLabel htmlFor="crawl-ignore-query">
            {t("ui.ignore-query-parameters.a5dc99b1")}
          </FieldLabel>
        </Field>

        <MultiValueField
          id="crawl-allowed-subdomains"
          label="Allowed subdomains"
          addLabel="Add subdomain"
          placeholder="sub.example.go.id"
          description="Optional subdomains of the base host to allow."
          items={value.options.allowedSubdomains}
          errors={fieldErrors("allowedSubdomains")}
          disabled={disabled}
          onChange={(allowedSubdomains) => {
            update({ ...requiredValue(value.options), allowedSubdomains });
          }}
        />

        <FieldSet>
          <FieldLegend>{t("ui.scrape-options.bd08d24a")}</FieldLegend>
          <ScrapeOptionsFields
            idPrefix="crawl-scrape"
            errorsPrefix="options.scrape."
            value={value.options.scrape}
            errors={errors}
            disabled={disabled}
            onChange={(scrape) => {
              update({ ...requiredValue(value.options), scrape });
            }}
          />
        </FieldSet>
      </FieldGroup>
    </FieldSet>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
