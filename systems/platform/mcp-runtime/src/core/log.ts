export type RuntimeLogEvent = {
  event: string;
  serverSlug?: string;
  sessionIdHash?: string;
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
