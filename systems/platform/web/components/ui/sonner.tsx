"use client";

import { useTheme } from "next-themes";
import { cssVariables } from "@/lib/css-variables";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import {
  CircleCheckIcon,
  InfoIcon,
  TriangleAlertIcon,
  OctagonXIcon,
  Loader2Icon,
} from "lucide-react";
import { renderElement } from "@/lib/render-element";
const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();
  return renderElement(Sonner, {
    theme: theme === "dark" || theme === "light" ? theme : "system",
    className: "toaster group",
    icons: {
      success: <CircleCheckIcon className="size-4" />,
      info: <InfoIcon className="size-4" />,
      warning: <TriangleAlertIcon className="size-4" />,
      error: <OctagonXIcon className="size-4" />,
      loading: <Loader2Icon className="size-4 animate-spin" />,
    },
    style: cssVariables({
      "--normal-bg": "var(--popover)",
      "--normal-text": "var(--popover-foreground)",
      "--normal-border": "var(--border)",
      "--border-radius": "var(--radius)",
    }),
    toastOptions: {
      classNames: {
        toast: "cn-toast",
      },
    },
    ...props,
  });
};
export { Toaster };
