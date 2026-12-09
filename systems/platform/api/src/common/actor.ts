export type Membership = {
  institutionId: string;
  institutionSlug: string;
  institutionName: string;
  institutionLogoPath?: string | null;
  institutionStatus: "active" | "inactive";
  membershipStatus: "active" | "inactive";
  role: "institution_admin";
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

export type CitizenActor = {
  kind: "citizen";
  bindingHash: string;
};

export type InternalActor = {
  kind: "internal";
  workerId: string;
};

export type RequestActor = UserActor | CitizenActor | InternalActor;

export function isUser(actor: RequestActor | undefined): actor is UserActor {
  return actor?.kind === "user";
}

export function isCitizen(actor: RequestActor | undefined): actor is CitizenActor {
  return actor?.kind === "citizen";
}

export function isInternal(actor: RequestActor | undefined): actor is InternalActor {
  return actor?.kind === "internal";
}
