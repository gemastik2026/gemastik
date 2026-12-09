"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const STUDIO_PATTERN = /\/skills(\/|$)/;

export function useUnsavedChanges(
  isDirty: boolean,
  message = "Perubahan belum disimpan. Tinggalkan halaman?",
) {
  const router = useRouter();
  useEffect(() => {
    if (!isDirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const click = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (
        !(target instanceof HTMLAnchorElement) ||
        target.target === "_blank" ||
        target.origin !== window.location.origin
      )
        return;
      if (target.hasAttribute("download")) return;
      if (STUDIO_PATTERN.test(target.pathname)) return;
      event.preventDefault();
      if (window.confirm(message)) {
        router.push(`${target.pathname}${target.search}${target.hash}`);
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [isDirty, message, router]);
}
