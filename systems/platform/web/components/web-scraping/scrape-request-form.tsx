"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import type { ScrapeJobRequest, ScrapeOptions } from "@/lib/web-scraping/job-schema";
import { MultiValueField } from "./multi-value-field";
import { t } from "@/lib/i18n";

export type ScrapeRequestDraft = Extract<ScrapeJobRequest, { operation: "scrape" }>;

export type ScrapeRequestFormProps = {
  value: ScrapeRequestDraft;
  errors: Record<string, string[]>;
  disabled: boolean;
  onChange: (value: ScrapeRequestDraft) => void;
};

const FORMAT_OPTIONS: Array<{
  value: ScrapeOptions["additionalFormats"][number];
  label: string;
}> = [
  { value: "html", label: "HTML" },
  { value: "rawHtml", label: "Raw HTML" },
  { value: "links", label: "Links" },
  { value: "images", label: "Images" },
  { value: "screenshot", label: "Screenshot" },
  { value: "fullPageScreenshot", label: "Full page screenshot" },
  { value: "attributes", label: "Attributes" },
  { value: "metadata", label: "Metadata" },
];

function AttributeRows({
  idPrefix,
  errorsPrefix,
  value,
  errors,
  disabled,
  onChange,
}: {
  idPrefix: string;
  errorsPrefix: string;
  value: ScrapeOptions["attributes"];
  errors: Record<string, string[]>;
  disabled: boolean;
  onChange: (value: ScrapeOptions["attributes"]) => void;
}) {
  const [selector, setSelector] = useState("");
  const [attribute, setAttribute] = useState("");
  const fieldErrors = errors[`${errorsPrefix}attributes`] ?? [];

  function add() {
    const trimmedSelector = selector.trim();
    const trimmedAttribute = attribute.trim();
    if (trimmedSelector && trimmedAttribute) {
      onChange([...value, { selector: trimmedSelector, attribute: trimmedAttribute }]);
    }
    setSelector("");
    setAttribute("");
  }

  return (
    <FieldSet data-invalid={Boolean(fieldErrors.length)}>
      <FieldLegend>{t("ui.attributes.a6652617")}</FieldLegend>
      <FieldGroup className="gap-3">
        <div className="grid gap-2 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-attribute-selector`}>
              {t("ui.attribute-selector.cc9ede2f")}
            </FieldLabel>
            <Input
              id={`${idPrefix}-attribute-selector`}
              value={selector}
              disabled={disabled}
              onChange={(event) => {
                setSelector(event.currentTarget.value);
              }}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-attribute-name`}>
              {t("ui.attribute-name.fd11efd3")}
            </FieldLabel>
            <Input
              id={`${idPrefix}-attribute-name`}
              value={attribute}
              disabled={disabled}
              onChange={(event) => {
                setAttribute(event.currentTarget.value);
              }}
            />
          </Field>
        </div>
        <div>
          <Button type="button" variant="outline" disabled={disabled} onClick={add}>
            {t("ui.add-attribute.c0c18193")}
          </Button>
        </div>
        {value.length ? (
          <ul className="flex flex-col gap-2">
            {value.map((row, index) => (
              <li
                key={`${row.selector}-${row.attribute}-${String(index)}`}
                className="flex items-center gap-2"
              >
                <span className="min-w-0 flex-1 truncate text-sm">
                  {row.selector} â†’ {row.attribute}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled}
                  aria-label={`Remove ${row.selector}`}
                  onClick={() => {
                    onChange(value.filter((_, i) => i !== index));
                  }}
                >
                  {t("ui.remove.e963907d")}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <FieldError errors={fieldErrors.map((message) => ({ message }))} />
      </FieldGroup>
    </FieldSet>
  );
}

export function ScrapeOptionsFields({
  idPrefix,
  errorsPrefix,
  value,
  errors,
  disabled,
  onChange,
}: {
  idPrefix: string;
  errorsPrefix: string;
  value: ScrapeOptions;
  errors: Record<string, string[]>;
  disabled: boolean;
  onChange: (value: ScrapeOptions) => void;
}) {
  const fieldErrors = (key: string) => errors[`${errorsPrefix}${key}`] ?? [];

  function toggleFormat(format: ScrapeOptions["additionalFormats"][number]) {
    const present = value.additionalFormats.includes(format);
    onChange({
      ...value,
      additionalFormats: present
        ? value.additionalFormats.filter((item) => item !== format)
        : [...value.additionalFormats, format],
    });
  }

  return (
    <FieldGroup className="gap-4">
      <FieldSet data-invalid={Boolean(fieldErrors("additionalFormats").length)}>
        <FieldLegend>{t("ui.additional-formats.52ce16d3")}</FieldLegend>
        <FieldGroup className="gap-3">
          {FORMAT_OPTIONS.map((option) => (
            <Field key={option.value} orientation="horizontal" className="gap-2">
              <Checkbox
                id={`${idPrefix}-format-${option.value}`}
                checked={value.additionalFormats.includes(option.value)}
                onCheckedChange={() => {
                  toggleFormat(option.value);
                }}
              />
              <FieldLabel htmlFor={`${idPrefix}-format-${option.value}`}>{option.label}</FieldLabel>
            </Field>
          ))}
        </FieldGroup>
        <FieldError errors={fieldErrors("additionalFormats").map((message) => ({ message }))} />
      </FieldSet>

      <Field orientation="horizontal">
        <Switch
          id={`${idPrefix}-only-main-content`}
          checked={value.onlyMainContent}
          onCheckedChange={(checked) => {
            onChange({ ...value, onlyMainContent: checked });
          }}
        />
        <FieldLabel htmlFor={`${idPrefix}-only-main-content`}>
          {t("ui.only-main-content.0cef556d")}
        </FieldLabel>
      </Field>

      <MultiValueField
        id={`${idPrefix}-include-selectors`}
        label="Include selectors"
        addLabel="Add selector"
        placeholder=".content"
        description="CSS selectors for content to keep."
        items={value.includeSelectors}
        errors={fieldErrors("includeSelectors")}
        disabled={disabled}
        onChange={(includeSelectors) => {
          onChange({ ...value, includeSelectors });
        }}
      />
      <MultiValueField
        id={`${idPrefix}-exclude-selectors`}
        label="Exclude selectors"
        addLabel="Add selector"
        placeholder=".ads"
        description="CSS selectors for content to remove."
        items={value.excludeSelectors}
        errors={fieldErrors("excludeSelectors")}
        disabled={disabled}
        onChange={(excludeSelectors) => {
          onChange({ ...value, excludeSelectors });
        }}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <Field data-invalid={Boolean(fieldErrors("waitMs").length)}>
          <FieldLabel htmlFor={`${idPrefix}-wait`}>{t("ui.wait-ms.3c4fcf99")}</FieldLabel>
          <Input
            id={`${idPrefix}-wait`}
            type="number"
            min={0}
            max={10_000}
            value={value.waitMs}
            onChange={(event) => {
              onChange({ ...value, waitMs: Number(event.currentTarget.value) });
            }}
          />
          <FieldDescription>{t("ui.delay-before-capture-from-0-to-1.a85c7f61")}</FieldDescription>
          <FieldError errors={fieldErrors("waitMs").map((message) => ({ message }))} />
        </Field>
        <Field data-invalid={Boolean(fieldErrors("timeoutMs").length)}>
          <FieldLabel htmlFor={`${idPrefix}-timeout`}>{t("ui.timeout-ms.d49fd46c")}</FieldLabel>
          <Input
            id={`${idPrefix}-timeout`}
            type="number"
            min={1_000}
            max={30_000}
            value={value.timeoutMs}
            onChange={(event) => {
              onChange({ ...value, timeoutMs: Number(event.currentTarget.value) });
            }}
          />
          <FieldDescription>{t("ui.capture-timeout-from-1-000-to-30.dbecb5ff")}</FieldDescription>
          <FieldError errors={fieldErrors("timeoutMs").map((message) => ({ message }))} />
        </Field>
      </div>

      <Field orientation="horizontal">
        <Switch
          id={`${idPrefix}-mobile`}
          checked={value.mobile}
          onCheckedChange={(checked) => {
            onChange({ ...value, mobile: checked });
          }}
        />
        <FieldLabel htmlFor={`${idPrefix}-mobile`}>{t("ui.mobile-emulation.263c8d8a")}</FieldLabel>
      </Field>
      <Field orientation="horizontal">
        <Switch
          id={`${idPrefix}-block-ads`}
          checked={value.blockAds}
          onCheckedChange={(checked) => {
            onChange({ ...value, blockAds: checked });
          }}
        />
        <FieldLabel htmlFor={`${idPrefix}-block-ads`}>{t("ui.block-ads.fcfb8aeb")}</FieldLabel>
      </Field>
      <AttributeRows
        idPrefix={idPrefix}
        errorsPrefix={errorsPrefix}
        value={value.attributes}
        errors={errors}
        disabled={disabled}
        onChange={(attributes) => {
          onChange({ ...value, attributes });
        }}
      />
    </FieldGroup>
  );
}

export function ScrapeRequestForm({ value, errors, disabled, onChange }: ScrapeRequestFormProps) {
  const sourceUrlErrors = (errors as Record<string, string[] | undefined>)["sourceUrl"] ?? [];
  return (
    <FieldSet disabled={disabled}>
      <FieldGroup className="gap-4">
        <Field data-invalid={Boolean(sourceUrlErrors.length)}>
          <FieldLabel htmlFor="scrape-source-url">{t("ui.public-url.07dc5c14")}</FieldLabel>
          <Input
            id="scrape-source-url"
            value={value.sourceUrl}
            onChange={(event) => {
              onChange({ ...value, sourceUrl: event.currentTarget.value });
            }}
            aria-describedby="scrape-source-url-description"
          />
          <FieldDescription id="scrape-source-url-description">
            {t("ui.markdown-is-always-included-in-t.7a8de538")}
          </FieldDescription>
          <FieldError errors={sourceUrlErrors.map((message) => ({ message }))} />
        </Field>
        <ScrapeOptionsFields
          idPrefix="scrape"
          errorsPrefix="options."
          value={value.options}
          errors={errors}
          disabled={disabled}
          onChange={(options) => {
            onChange({ ...value, options });
          }}
        />
      </FieldGroup>
    </FieldSet>
  );
}
