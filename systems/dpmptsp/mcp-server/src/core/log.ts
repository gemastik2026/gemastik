export type RuntimeLogEvent = {
  event: "started" | "shutdown" | "sessionOpened" | "sessionClosed" | "sessionError";
  sessionIdHash?: string | undefined;
};
export type Logger = (event: RuntimeLogEvent) => void;
export function createLogger(level: string): Logger {
  void level;
  return (event) => {
    console.log(JSON.stringify({ ...event, _logged: new Date().toISOString() }));
  };
}
