"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

const STUDIO_PATTERN = /\/skills(\/|$)/;

export function useUnsavedChanges(isDirty: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!isDirty) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const click = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(target instanceof HTMLAnchorElement) || target.target === "_blank" || target.origin !== window.location.origin) return;
      if (STUDIO_PATTERN.test(target.pathname)) return;
      event.preventDefault();
      if (window.confirm("Perubahan draft belum disimpan. Tinggalkan halaman?")) {
        router.push(`${target.pathname}${target.search}${target.hash}`);
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", click, true);
    };
  }, [isDirty, router]);
}
