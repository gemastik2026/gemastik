export type Membership = {
  institutionId: string;
  institutionSlug: string;
  institutionName: string;
  institutionLogoPath?: string | null | undefined;
  institutionStatus: "active" | "inactive";
  membershipStatus: "active" | "inactive";
  role: string;
};

export type UserActor = {
  kind: "user";
  userId: string;
  email: string;
  displayName: string | null;
  globalRole: "platform_admin" | null;
  disabled: boolean;
  memberships: Membership[];
  sessionId: string;
};

type CitizenActor = {
  kind: "citizen";
  bindingHash: string;
};

type InternalActor = {
  kind: "internal";
  workerId: string;
};

export type RequestActor = UserActor | CitizenActor | InternalActor;
