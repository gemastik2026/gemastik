export type RuntimeLogEvent = {
  event: "started" | "shutdown" | "sessionOpened" | "sessionClosed" | "sessionError" | "toolCall";
  sessionIdHash?: string | undefined;
  toolName?: string | undefined;
  durationMs?: number | undefined;
  outcome?: "success" | "failure" | "cancelled" | undefined;
  errorCode?: string | undefined;
};

export type Logger = (event: RuntimeLogEvent) => void;

export function createLogger(level: string): Logger {
  void level;
  return (event: RuntimeLogEvent) => {
    console.log(JSON.stringify({ ...event, _logged: new Date().toISOString() }));
  };
}
