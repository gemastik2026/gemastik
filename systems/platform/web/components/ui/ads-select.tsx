"use client";

import AtlasSelect from "@atlaskit/select";
import { isRecord } from "@/lib/validation";

export type AdsSelectOption = {
  value: string;
  label: string;
  isDisabled?: boolean | undefined;
};

type SingleValue = AdsSelectOption | null;

type AdsSelectProps = {
  options: readonly AdsSelectOption[];
  value?: string | undefined;
  defaultValue?: string | undefined;
  onChange?: ((value: string) => void) | undefined;
  name?: string | undefined;
  id?: string | undefined;
  ariaLabel?: string | undefined;
  placeholder?: string | undefined;
  isDisabled?: boolean | undefined;
  required?: boolean | undefined;
  testId?: string | undefined;
  spacing?: "compact" | "default" | undefined;
};

function optionValue(
  options: readonly AdsSelectOption[],
  value: string | undefined,
): SingleValue | undefined {
  if (value === undefined) return undefined;
  return options.find((option) => option.value === value) ?? null;
}

export function AdsSelect({
  options,
  value,
  defaultValue,
  onChange,
  name,
  id,
  ariaLabel,
  placeholder,
  isDisabled = false,
  required = false,
  testId,
  spacing = "default",
}: AdsSelectProps) {
  const selected = optionValue(options, value);
  const defaultSelected = optionValue(options, defaultValue);
  return (
    <AtlasSelect
      options={[...options]}
      spacing={spacing}
      isDisabled={isDisabled}
      isClearable={false}
      isSearchable={false}
      isRequired={required}
      placeholder={placeholder}
      {...(selected !== undefined ? { value: selected } : {})}
      {...(defaultSelected !== undefined ? { defaultValue: defaultSelected } : {})}
      {...(name !== undefined ? { name } : {})}
      {...(id !== undefined ? { inputId: id } : {})}
      {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
      {...(testId !== undefined ? { testId } : {})}
      onChange={(option: unknown) => {
        if (isRecord(option) && typeof option["value"] === "string") {
          onChange?.(option["value"]);
        } else {
          onChange?.("");
        }
      }}
    />
  );
}
