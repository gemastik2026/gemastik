"use client";

import AtlasButton from "@atlaskit/button/default/button";
import LinkButton from "@atlaskit/button/link";
import {
  cloneElement,
  createElement,
  forwardRef,
  isValidElement,
  useCallback,
  type ComponentProps,
  type FocusEvent,
  type ForwardedRef,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { isRecord } from "@/lib/validation";

type ButtonVariant = "default" | "outline" | "secondary" | "ghost" | "destructive" | "link";
type ButtonSize = "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";

type ButtonStyleProps = {
  variant?: ButtonVariant | null | undefined;
  size?: ButtonSize | null | undefined;
  className?: string | undefined;
};

type NativeButtonProps = Omit<
  ComponentProps<"button">,
  "className" | "style" | "onClick" | "onFocus" | "onBlur" | "disabled"
>;

type ButtonProps = NativeButtonProps &
  ButtonStyleProps & {
    children?: ReactNode;
    disabled?: boolean | undefined;
    onClick?: ((event: MouseEvent<HTMLElement>) => void) | undefined;
    onFocus?: ((event: FocusEvent<HTMLElement>) => void) | undefined;
    onBlur?: ((event: FocusEvent<HTMLElement>) => void) | undefined;
    render?: ReactElement | undefined;
    nativeButton?: boolean | undefined;
  };

function appearanceFor(variant: ButtonVariant | null | undefined) {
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

function variantClassName(
  variant: ButtonVariant | null | undefined,
  size: ButtonSize | null | undefined,
  className: string | undefined,
): string {
  return ["ads-button", variantClass(variant), sizeClass(size), className]
    .filter(Boolean)
    .join(" ");
}

function buttonVariants(input: ButtonStyleProps = {}): string {
  return variantClassName(input.variant ?? "default", input.size ?? "default", input.className);
}

function applyClassNames(node: Element | null, classNames: string): void {
  if (!node) return;
  node.setAttribute("data-slot", "button");
  for (const name of classNames.split(/\s+/)) {
    if (name) node.classList.add(name);
  }
}

function assignRef<T>(ref: ForwardedRef<T>, node: T | null): void {
  if (typeof ref === "function") ref(node);
  else if (ref) ref.current = node;
}

function hasHref(render: ReactElement | undefined): { href: string; onClick: unknown } | null {
  if (!isValidElement(render)) return null;
  const renderProps: unknown = render.props;
  if (!isRecord(renderProps)) return null;
  const href = renderProps["href"];
  if (typeof href !== "string") return null;
  return { href, onClick: renderProps["onClick"] };
}

type EventHandler = (event: MouseEvent<HTMLElement>) => void;

function isEventHandler(value: unknown): value is EventHandler {
  return typeof value === "function";
}

function ButtonImpl(
  {
    className,
    variant = "default",
    size = "default",
    nativeButton: _nativeButton,
    render,
    disabled,
    children,
    onClick,
    onFocus,
    onBlur,
    type,
    id,
    title,
    "aria-label": ariaLabel,
    ...props
  }: ButtonProps,
  ref: ForwardedRef<HTMLButtonElement>,
): ReactElement {
  const classNames = variantClassName(variant, size, className);
  const mergedRef = useCallback(
    (node: HTMLButtonElement | null) => {
      assignRef(ref, node);
      applyClassNames(node, classNames);
    },
    [classNames, ref],
  );
  const link = hasHref(render);
  if (link) {
    const linkProps = {
      href: link.href,
      role: "button" as const,
      appearance: appearanceFor(variant),
      isDisabled: Boolean(disabled),
      children,
      onClick: (event: MouseEvent<HTMLAnchorElement>) => {
        if (isEventHandler(link.onClick)) link.onClick(event);
        onClick?.(event);
      },
      ...(id !== undefined ? { id } : {}),
      ...(title !== undefined ? { title } : {}),
      ...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {}),
      ...(onFocus ? { onFocus } : {}),
      ...(onBlur ? { onBlur } : {}),
    };
    return createElement(LinkButton, linkProps);
  }
  const atlasProps: Record<string, unknown> & { children: ReactNode } = {
    ...props,
    type: type ?? "button",
    appearance: appearanceFor(variant),
    isDisabled: Boolean(disabled),
    children,
    onClick: (event: MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
    },
    ...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {}),
    ...(onFocus ? { onFocus } : {}),
    ...(onBlur ? { onBlur } : {}),
  };
  const baseElement = <AtlasButton ref={mergedRef}>{null}</AtlasButton>;
  return cloneElement(baseElement, atlasProps);
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(ButtonImpl);
export { Button, buttonVariants };
