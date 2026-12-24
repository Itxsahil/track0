import type { Condition, ExpressionBuilder } from "@rocicorp/zero";

import type { Schema } from "./schema";

const ADMIN_ROLES = ["owner", "admin"];

/**
 * Which teams someone can see, as a filter on the team table. It follows
 * loadTeamAccess in packages/api: owners and admins see every team,
 * members see public teams and the private teams they joined, and guests
 * see only the teams they joined. Better Auth stores several roles as
 * "admin,member", and the first one counts.
 */
export function teamVisibleTo(userId: string) {
  return ({
    and,
    cmp,
    exists,
    or,
  }: ExpressionBuilder<"team", Schema>): Condition =>
    or(
      exists("workspaceMembers", (members) =>
        members
          .where("userId", userId)
          .where(({ cmp: compare, or: either }) =>
            either(
              compare("role", "IN", ADMIN_ROLES),
              ...ADMIN_ROLES.map((role) => compare("role", "LIKE", `${role},%`))
            )
          )
      ),
      and(
        cmp("private", false),
        exists("workspaceMembers", (members) =>
          members
            .where("userId", userId)
            .where("role", "!=", "guest")
            .where("role", "NOT LIKE", "guest,%")
        )
      ),
      and(
        exists("teamMembers", (members) => members.where("userId", userId)),
        exists("workspaceMembers", (members) => members.where("userId", userId))
      )
    );
}
