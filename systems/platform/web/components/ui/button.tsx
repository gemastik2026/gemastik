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
import { buttonAppearance, buttonClassName, type ButtonStyleProps } from "./button-variants";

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
  const classNames = buttonClassName(variant, size, className);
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
      appearance: buttonAppearance(variant),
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
    appearance: buttonAppearance(variant),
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
export { Button };
