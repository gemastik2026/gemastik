export type SummaryActivityItem = {
  id: number;
  action: string;
  objectType: string;
  result: string;
  createdAt: string;
  ownerLabel?: string | undefined;
};

export type SummaryActivityState =
  { status: "loaded"; items: SummaryActivityItem[] } | { status: "unavailable" };
