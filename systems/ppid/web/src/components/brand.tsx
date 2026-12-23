import emblem from "@/assets/Logo-Bojonegoro.png";
import { cn } from "@/lib/utils";
import { t } from "@/lib/i18n";

type PpIdIdentityProps = {
  className?: string | undefined;

  showCaption?: boolean | undefined;
};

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
          <span className="sm:hidden">{t("ui.ppid-bojonegoro.f2ae072c")}</span>
          <span className="hidden sm:block">{t("ui.ppid-kabupaten-bojonegoro.df48a852")}</span>
        </span>
        {showCaption ? (
          <span className="block truncate text-xs text-muted-foreground">
            {t("ui.sistem-internal.78b9b5aa")}
          </span>
        ) : null}
      </div>
    </div>
  );
}
