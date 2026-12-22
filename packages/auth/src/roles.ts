import { createAccessControl } from "better-auth/plugins/access";
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from "better-auth/plugins/organization/access";

/** Better Auth's organization permissions, with track0's roles on top. */
export const ac = createAccessControl(defaultStatements);

/**
 * Workspace roles. Owners and admins manage the workspace and see every
 * team. Members see every team except private ones they don't belong to.
 * Guests (people outside the company) see only the teams they're added
 * to and can't change workspace settings or invite anyone.
 */
export const roles = {
  owner: ac.newRole(ownerAc.statements),
  admin: ac.newRole(adminAc.statements),
  member: ac.newRole(memberAc.statements),
  guest: ac.newRole({ ac: ["read"] }),
};
