const BROKER_COMMANDS = new Set([
  "staging-broker",
  "jit-launcher",
  "staging-evidence",
  "staging-finalizer",
]);

export function isBrokerCommandName(value: string): boolean {
  return BROKER_COMMANDS.has(value);
}
