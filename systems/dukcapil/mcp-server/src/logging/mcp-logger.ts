import { Injectable } from "@nestjs/common";

export type RuntimeLogEvent = {
  event: "started" | "shutdown" | "sessionOpened" | "sessionClosed" | "sessionError";
  sessionIdHash?: string | undefined;
};

@Injectable()
export class McpLogger {
  log(event: RuntimeLogEvent): void {
    console.log(JSON.stringify({ ...event, _logged: new Date().toISOString() }));
  }
}
