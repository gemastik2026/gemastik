export const JAKARTA_OFFSET_MS = 7 * 60 * 60 * 1000;
export const ROMAN_MONTHS = [
  "",
  "I",
  "II",
  "III",
  "IV",
  "V",
  "VI",
  "VII",
  "VIII",
  "IX",
  "X",
  "XI",
  "XII",
] as const;

export function utcNow(): Date {
  return new Date();
}

function jakartaParts(value: Date): { year: number; month: number } {
  const shifted = new Date(value.getTime() + JAKARTA_OFFSET_MS);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1 };
}

export function numberedTicket(id: number, createdAt: Date, code: string): string {
  const { year, month } = jakartaParts(createdAt);
  const roman = ROMAN_MONTHS[month - 1] ?? "";
  return `${String(id).padStart(3, "0")}/${code}/${roman}/${String(year)}`;
}

export function informationTicketNumber(id: number, createdAt: Date): string {
  return numberedTicket(id, createdAt, "PPID");
}

export function objectionTicketNumber(id: number, createdAt: Date): string {
  return numberedTicket(id, createdAt, "KBR");
}

export function jakartaDateKey(value: Date): string {
  return new Date(value.getTime() + JAKARTA_OFFSET_MS).toISOString().slice(0, 10);
}

export function jakartaDate(year: number, month: number, day: number): Date {
  return new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0) - JAKARTA_OFFSET_MS);
}

export function addDays(value: Date, days: number): Date {
  return new Date(value.getTime() + days * 24 * 60 * 60 * 1000);
}

export function rejectControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 && value[index] !== "\n" && value[index] !== "\r" && value[index] !== "\t") {
      return true;
    }
  }
  return false;
}

export function hasInvalidUsernameCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) < 33) return true;
  }
  return false;
}

export function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}
