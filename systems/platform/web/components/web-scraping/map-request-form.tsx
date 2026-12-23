"use client";

import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { MapOptions, ScrapeJobRequest } from "@/lib/web-scraping/job-schema";
import { t } from "@/lib/i18n";

export type MapRequestDraft = Extract<ScrapeJobRequest, { operation: "map" }>;

export type MapRequestFormProps = {
  value: MapRequestDraft;
  errors: Record<string, string[]>;
  disabled: boolean;
  onChange: (value: MapRequestDraft) => void;
};

const SITEMAP_MODES: Array<{ value: MapOptions["sitemap"]; label: string }> = [
  { value: "include", label: "Include" },
  { value: "skip", label: "Skip" },
  { value: "only", label: "Only" },
];

export function MapRequestForm({ value, errors, disabled, onChange }: MapRequestFormProps) {
  const fieldErrors = (key: string) => errors[`options.${key}`] ?? [];
  const sourceUrlErrors = (errors as Record<string, string[] | undefined>)["sourceUrl"] ?? [];
  const update = (options: MapOptions) => {
    onChange({ ...value, options });
  };

  return (
    <FieldSet disabled={disabled}>
      <FieldGroup className="gap-4">
        <Field data-invalid={Boolean(sourceUrlErrors.length)}>
          <FieldLabel htmlFor="map-source-url">{t("ui.base-url.1dbd61f5")}</FieldLabel>
          <Input
            id="map-source-url"
            value={value.sourceUrl}
            onChange={(event) => {
              onChange({ ...value, sourceUrl: event.currentTarget.value });
            }}
            aria-describedby="map-source-url-description"
          />
          <FieldDescription id="map-source-url-description">
            {t("ui.public-site-whose-links-should-b.44deb617")}
          </FieldDescription>
          <FieldError errors={sourceUrlErrors.map((message) => ({ message }))} />
        </Field>

        <Field data-invalid={Boolean(fieldErrors("search").length)}>
          <FieldLabel htmlFor="map-search">{t("ui.search-terms.7857baef")}</FieldLabel>
          <Input
            id="map-search"
            value={value.options.search}
            onChange={(event) => {
              update({ ...requiredValue(value.options), search: event.currentTarget.value });
            }}
          />
          <FieldDescription>{t("ui.optional-terms-to-scope-discover.2a647f52")}</FieldDescription>
          <FieldError errors={fieldErrors("search").map((message) => ({ message }))} />
        </Field>

        <Field data-invalid={Boolean(fieldErrors("sitemap").length)}>
          <FieldLabel>{t("ui.sitemap.84ec3e71")}</FieldLabel>
          <ToggleGroup
            role="radio"
            value={[value.options.sitemap]}
            onValueChange={(values) => {
              const next = values.find(
                (mode): mode is MapOptions["sitemap"] =>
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
            id="map-include-subdomains"
            checked={value.options.includeSubdomains}
            onCheckedChange={(checked) => {
              update({ ...requiredValue(value.options), includeSubdomains: checked });
            }}
          />
          <FieldLabel htmlFor="map-include-subdomains">
            {t("ui.include-subdomains.c4f9e696")}
          </FieldLabel>
        </Field>

        <Field data-invalid={Boolean(fieldErrors("limit").length)}>
          <FieldLabel htmlFor="map-limit">{t("ui.page-limit.2b5ea7f9")}</FieldLabel>
          <Input
            id="map-limit"
            type="number"
            min={1}
            max={5_000}
            value={value.options.limit}
            onChange={(event) => {
              update({ ...requiredValue(value.options), limit: Number(event.currentTarget.value) });
            }}
          />
          <FieldDescription>{t("ui.maximum-discovered-urls-from-1-t.38a75058")}</FieldDescription>
          <FieldError errors={fieldErrors("limit").map((message) => ({ message }))} />
        </Field>

        <Field data-invalid={Boolean(fieldErrors("timeoutMs").length)}>
          <FieldLabel htmlFor="map-timeout">{t("ui.timeout-ms.d49fd46c")}</FieldLabel>
          <Input
            id="map-timeout"
            type="number"
            min={1_000}
            max={30_000}
            value={value.options.timeoutMs}
            onChange={(event) => {
              update({
                ...requiredValue(value.options),
                timeoutMs: Number(event.currentTarget.value),
              });
            }}
          />
          <FieldError errors={fieldErrors("timeoutMs").map((message) => ({ message }))} />
        </Field>
      </FieldGroup>
    </FieldSet>
  );
}

function requiredValue<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) throw new Error("Nilai wajib tidak tersedia");
  return value;
}
