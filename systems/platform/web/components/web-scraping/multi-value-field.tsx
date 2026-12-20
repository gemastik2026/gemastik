"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function MultiValueField({
  id,
  label,
  addLabel,
  placeholder,
  description,
  items,
  errors,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  addLabel: string;
  placeholder: string;
  description?: string | undefined;
  items: string[];
  errors?: string[] | undefined;
  disabled?: boolean | undefined;
  onChange: (items: string[]) => void;
}) {
  const [draft, setDraft] = useState("");
  const invalid = Boolean(errors?.length);

  function add() {
    const value = draft.trim();
    if (value && !items.includes(value)) onChange([...items, value]);
    setDraft("");
  }

  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <div className="flex gap-2">
        <Input
          id={id}
          aria-invalid={invalid}
          aria-describedby={description ? `${id}-description` : undefined}
          placeholder={placeholder}
          value={draft}
          disabled={disabled}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="outline" disabled={disabled} onClick={add}>
          {addLabel}
        </Button>
      </div>
      {description ? (
        <FieldDescription id={`${id}-description`}>{description}</FieldDescription>
      ) : null}
      {items.length ? (
        <ul className="flex flex-col gap-2">
          {items.map((item) => (
            <li key={item} className="flex items-center gap-2">
              <span className="min-w-0 flex-1 break-all text-sm">{item}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={disabled}
                aria-label={`Remove ${item}`}
                onClick={() => {
                  onChange(items.filter((candidate) => candidate !== item));
                }}
              >
                <X data-icon="inline-start" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <FieldError errors={errors?.map((message) => ({ message })) ?? []} />
    </Field>
  );
}
