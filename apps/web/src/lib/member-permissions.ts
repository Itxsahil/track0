export const ROLES = ["guest", "member", "admin", "owner"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return ROLES.some((role) => role === value);
}

/** Better Auth stores several roles as "admin,member"; the first counts. */
export function firstRole(role: string) {
  return role.split(",")[0] ?? "";
}

export function isOwner(role: string) {
  return firstRole(role) === "owner";
}

/** Owners and admins invite people, change roles and remove members. */
export function canManageMembers(role: string) {
  return isOwner(role) || firstRole(role) === "admin";
}

/** The roles someone may give to others: only an owner can make an owner. */
export function assignableRoles(myRole: string): Role[] {
  if (!canManageMembers(myRole)) {
    return [];
  }
  return ROLES.filter((role) => role !== "owner" || isOwner(myRole));
}

/**
 * What the signed-in person may do to a member, following the server's
 * rules, so the page only offers actions that will work. Anyone may leave,
 * except the only owner, who can't step down either.
 */
export function memberActions({
  myRole,
  role,
  isMe,
  ownerCount,
}: {
  myRole: string;
  role: string;
  isMe: boolean;
  ownerCount: number;
}): { roles: Role[]; canRemove: boolean } {
  if (isMe && isOwner(role) && ownerCount <= 1) {
    return { roles: [], canRemove: false };
  }
  // Admins can't change or remove an owner.
  const canManage =
    canManageMembers(myRole) && (isOwner(myRole) || !isOwner(role));
  return {
    roles: canManage ? assignableRoles(myRole) : [],
    canRemove: isMe || canManage,
  };
}

/**
 * Whether someone sees a team only because they're on it, so taking them
 * off hides it from them. Owners and admins see every team; guests see
 * only the teams they're on.
 */
export function needsTeamMembership(role: string, isPrivate: boolean) {
  return !canManageMembers(role) && (isPrivate || firstRole(role) === "guest");
}
