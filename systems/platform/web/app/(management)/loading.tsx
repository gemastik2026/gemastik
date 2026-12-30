"use client";

import Skeleton from "@atlaskit/skeleton";

export default function ManagementLoading() {
  return (
    <div
      role="status"
      aria-label="Memuat halaman"
      aria-busy="true"
      className="management-frame management-loading flex flex-col gap-6"
    >
      <Skeleton width="16rem" height="2.25rem" isShimmering />
      <Skeleton width="100%" height="6rem" borderRadius="var(--ds-radius-large)" isShimmering />
      <Skeleton width="100%" height="18rem" borderRadius="var(--ds-radius-large)" isShimmering />
    </div>
  );
}
