import {
  BriefcaseBusiness,
  HeartHandshake,
  IdCard,
  MessageSquareMore,
  ReceiptText,
  SquareActivity,
} from "lucide-react";
import type { ServiceTopic } from "@/lib/gov-agent-topics";

const ICONS = {
  "id-card": IdCard,
  briefcase: BriefcaseBusiness,
  heart: HeartHandshake,
  health: SquareActivity,
  receipt: ReceiptText,
  chat: MessageSquareMore,
} as const;

export function ServiceIcon({ icon }: Pick<ServiceTopic, "icon">) {
  const Icon = ICONS[icon];
  return <Icon aria-hidden="true" size={22} strokeWidth={2.2} />;
}
