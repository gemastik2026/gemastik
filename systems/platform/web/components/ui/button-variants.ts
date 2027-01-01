export type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
export type ButtonSize =
  "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";

export type ButtonStyleProps = {
  variant?: ButtonVariant | null | undefined;
  size?: ButtonSize | null | undefined;
  className?: string | undefined;
};

export function buttonAppearance(variant: ButtonVariant | null | undefined) {
  if (variant === "destructive") return "danger" as const;
  if (variant === "ghost" || variant === "link") return "subtle" as const;
  if (variant === "outline" || variant === "secondary") return "default" as const;
  return "primary" as const;
}

function variantClass(variant: ButtonVariant | null | undefined): string {
  if (variant === "destructive") return "ads-button--danger";
  if (variant === "ghost" || variant === "link") return "ads-button--subtle";
  if (variant === "outline" || variant === "secondary") return "ads-button--default";
  return "ads-button--primary";
}

function sizeClass(size: ButtonSize | null | undefined): string {
  if (size === "sm" || size === "xs" || size === "icon-sm" || size === "icon-xs") {
    return "ads-button--compact";
  }
  if (size === "icon" || size === "icon-lg") return "ads-button--icon";
  return "";
}

export function buttonClassName(
  variant: ButtonVariant | null | undefined,
  size: ButtonSize | null | undefined,
  className: string | undefined,
): string {
  return ["ads-button", variantClass(variant), sizeClass(size), className]
    .filter(Boolean)
    .join(" ");
}

export function buttonVariants(input: ButtonStyleProps = {}): string {
  return buttonClassName(input.variant ?? "default", input.size ?? "default", input.className);
}
