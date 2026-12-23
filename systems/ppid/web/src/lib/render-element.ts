import type * as React from "react";
import { jsx } from "react/jsx-runtime";

type Props = Record<string, unknown>;
type IntrinsicTag = keyof React.JSX.IntrinsicElements;

export function renderElement<P>(
  type: IntrinsicTag | React.ComponentType<P>,
  props: (P & Props) | null,
  ...children: React.ReactNode[]
): React.ReactElement {
  const input: Props = props ?? {};
  const { key: keyValue, ...rest } = input;
  const key = typeof keyValue === "string" || typeof keyValue === "number" ? keyValue : undefined;
  const finalProps =
    children.length === 0
      ? rest
      : children.length === 1
        ? { ...rest, children: children[0] }
        : { ...rest, children };
  return jsx(type, finalProps, key);
}
