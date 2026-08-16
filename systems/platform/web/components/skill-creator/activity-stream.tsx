"use client";

import { useEffect } from "react";
import type {
  CreatorStatus,
  CreatorTranscriptItem,
} from "@/lib/skill-creator/contracts";
import type { CreatorEventEnvelope } from "@/lib/skill-creator/contracts";
import type { SkillCreatorState } from "./reducer";
import { ActivityCard } from "./activity-card";

export function ActivityStream({
  transcript,
  events,
  timeline,
  status,
  savedTargetExists,
  onSelectArtifact,
  onRetry,
  onContinueManual,
  onRestartFromSaved,
}: {
  transcript: CreatorTranscriptItem[];
  events: CreatorEventEnvelope[];
  timeline: Array<{ kind: "transcript" | "event"; id: string }>;
  status: CreatorStatus;
  savedTargetExists: boolean;
  onSelectArtifact: (artifact: SkillCreatorState["selectedArtifact"]) => void;
  onRetry: () => void;
  onContinueManual: () => void;
  onRestartFromSaved: () => void;
}) {
  const transcriptById = new Map(transcript.map((item) => [item.id, item]));
  const eventById = new Map(events.map((event) => [event.eventId, event]));
  const visibleTimeline = timeline.filter((entry) => {
    if (entry.kind !== "event") return true;
    const eventType = eventById.get(entry.id)?.type;
    return eventType !== "session_started" && eventType !== "operation_completed";
  });
  const lastTranscriptId =
    [...visibleTimeline].reverse().find((entry) => entry.kind === "transcript")?.id ?? null;
  const waitingQuestionId = status === "waiting_admin" ? lastTranscriptId : null;

  useEffect(() => {
    if (waitingQuestionId === null) return;
    const element = document.querySelector<HTMLElement>("[data-waiting-question]");
    element?.focus();
  }, [waitingQuestionId]);

  return (
    <ol aria-label="Aktivitas pembuatan skill" className="flex flex-col gap-3">
      {visibleTimeline.map((entry) => {
        if (entry.kind === "transcript") {
          const item = transcriptById.get(entry.id);
          if (!item) return null;
          const isQuestion = item.id === waitingQuestionId;
          return (
            <li key={entry.id}>
              <MessageRegion
                item={item}
                isQuestion={isQuestion}
                ariaLabel={isQuestion ? "Pertanyaan yang menunggu jawaban" : undefined}
              />
            </li>
          );
        }

        const event = eventById.get(entry.id);
        if (!event) return null;
        return (
          <li key={entry.id}>
            <ActivityCard
              event={event}
              onOpenArtifact={onSelectArtifact}
              onRetry={onRetry}
              onContinueManual={onContinueManual}
              onRestartFromSaved={onRestartFromSaved}
              savedTargetExists={savedTargetExists && status === "error"}
            />
          </li>
        );
      })}

      {visibleTimeline.length === 0 ? (
        <li>
          <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
            Mulai dengan memberikan arahan di bawah. AI akan menunjukkan setiap aktivitas di sini.
          </p>
        </li>
      ) : null}
    </ol>
  );
}

function MessageRegion({
  item,
  isQuestion,
  ariaLabel,
}: {
  item: CreatorTranscriptItem;
  isQuestion: boolean;
  ariaLabel?: string;
}) {
  const admin = item.role === "admin";
  return (
    <div
      data-waiting-question={isQuestion ? "" : undefined}
      tabIndex={isQuestion ? -1 : undefined}
      aria-label={ariaLabel}
      className={`rounded-lg border p-3 ${
        admin ? "ml-auto border-border bg-muted/50" : "border-border bg-card"
      } ${admin ? "max-w-[85%]" : "max-w-[92%]"}`}
    >
      <p className="mb-1 text-xs font-medium text-muted-foreground">
        {admin ? "Anda" : "AI"}
      </p>
      <p className="whitespace-pre-wrap text-sm">{item.content}</p>
    </div>
  );
}
