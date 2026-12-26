import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import type { Role } from "@/lib/member-permissions";
import { firstRole, isRole } from "@/lib/member-permissions";
import { orpc } from "@/utils/orpc";

/** Each role's name, and what it allows, for menus and the invite dialog. */
export const ROLE_INFO: Record<Role, { label: string; description: string }> = {
  owner: {
    label: "Owner",
    description: "Full control, including deleting the workspace",
  },
  admin: {
    label: "Admin",
    description: "Sees every team; manages people and settings",
  },
  member: {
    label: "Member",
    description: "Works in public teams and the private teams they're in",
  },
  guest: {
    label: "Guest",
    description: "For people outside your company; sees only teams you add",
  },
};

/** A stored role as one of the roles above; unknown ones act as members. */
export function toRole(role: string): Role {
  const first = firstRole(role);
  return isRole(first) ? first : "member";
}

/** The page an invited person opens to join. */
export function inviteLink(invitationId: string) {
  return new URL(`/invite/${invitationId}`, window.location.origin).toString();
}

/** Better Auth reports errors in the result; turn them into thrown ones. */
export async function unwrap<T>(
  promise: Promise<{ data: T | null; error: { message?: string } | null }>
): Promise<T | null> {
  const result = await promise;
  if (result.error) {
    throw new Error(result.error.message ?? "Something went wrong");
  }
  return result.data;
}

/** Reloads the members and invitations after a change to either. */
export function useRefreshMembers(organizationId: string) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    queryClient.invalidateQueries({
      queryKey: ["invitations", organizationId],
    });
    queryClient.invalidateQueries({ queryKey: orpc.workspaces.key() });
  }, [queryClient, organizationId]);
}
