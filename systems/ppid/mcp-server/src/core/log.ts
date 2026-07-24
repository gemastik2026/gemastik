export type RuntimeLogEvent = {
  event: "started" | "shutdown" | "sessionOpened" | "sessionClosed" | "sessionError" | "toolCall";
  sessionIdHash?: string;
  toolName?: string;
  durationMs?: number;
  outcome?: "success" | "failure" | "cancelled";
  errorCode?: string;
};

export type Logger = (event: RuntimeLogEvent) => void;

export function createLogger(level: string): Logger {
  void level;
  return (event: RuntimeLogEvent) => {
    console.log(JSON.stringify({ ...event, _logged: new Date().toISOString() }));
  };
}
