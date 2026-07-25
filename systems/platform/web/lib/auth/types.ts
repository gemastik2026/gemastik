export type VerifiedMembership = {
  institutionId: string;
  institutionSlug: string;
  institutionName: string;
  institutionLogoUrl: string;
  institutionStatus: "active" | "inactive";
  membershipStatus: "active" | "inactive";
  role: string;
};

export type VerifiedActor = {
  id: string;
  email: string;
  displayName: string | null;
  globalRole: "platform_admin" | null;
  disabled: boolean;
  memberships: VerifiedMembership[];
};
