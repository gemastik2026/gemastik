import emblem from "@/assets/Logo-Bojonegoro.png";
import { cn } from "@/lib/utils";

type PpIdIdentityProps = {
  className?: string;
  /** Hide the "Sistem internal" caption when vertical room is scarce. */
  showCaption?: boolean;
};

/**
 * Shared PPID identity block used by the admin header and the standalone login header.
 */
export function PpIdIdentity({ className, showCaption = true }: PpIdIdentityProps) {
  return (
    <div className={cn("flex min-w-0 items-center gap-3", className)}>
      <img
        src={emblem}
        alt=""
        aria-hidden="true"
        className="size-9 shrink-0 object-contain sm:size-10"
      />
      <div className="min-w-0 leading-tight">
        <span className="block truncate text-sm font-bold text-foreground">
          <span className="sm:hidden">PPID Bojonegoro</span>
          <span className="hidden sm:block">PPID Kabupaten Bojonegoro</span>
        </span>
        {showCaption ? (
          <span className="block truncate text-xs text-muted-foreground">Sistem internal</span>
        ) : null}
      </div>
    </div>
  );
}
