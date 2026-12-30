import { X } from "lucide-react";
import Image from "next/image";
import { t } from "@/lib/i18n";

type FloatingAgentProps = {
  onOpen: (trigger: HTMLButtonElement) => void;
  showTooltip: boolean;
  onDismissTooltip: () => void;
};

export function FloatingAgent({ onOpen, showTooltip, onDismissTooltip }: FloatingAgentProps) {
  return (
    <div className="floating-agent" data-testid="floating-agent">
      {showTooltip ? (
        <div className="floating-agent__tooltip">
          <div aria-hidden="true">
            <strong>{t("ui.butuh-bantuan-layanan.d7da7918")}</strong>
            <span>{t("ui.chat-dengan-gov-agent.9db3e605")}</span>
          </div>
          <button
            className="floating-agent__tooltip-close"
            type="button"
            aria-label="Tutup pemberitahuan Gov-Agent"
            onClick={onDismissTooltip}
          >
            <X aria-hidden="true" size={15} strokeWidth={2} />
          </button>
        </div>
      ) : null}
      <button
        className="floating-agent__button"
        type="button"
        aria-label="Buka bantuan Gov-Agent"
        onClick={(event) => {
          onOpen(event.currentTarget);
        }}
      >
        <Image
          className="floating-agent__mascot"
          src="/images/gov-agent-avatar-jati.png"
          alt=""
          width={137}
          height={171}
          sizes="72px"
        />
      </button>
    </div>
  );
}
