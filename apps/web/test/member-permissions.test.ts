import { describe, expect, test } from "bun:test";

import {
  assignableRoles,
  canManageMembers,
  memberActions,
  needsTeamMembership,
} from "../src/lib/member-permissions";

const NOTHING = { roles: [], canRemove: false };

describe("member permissions", () => {
  test("only owners and admins manage members", () => {
    expect(canManageMembers("owner")).toBe(true);
    expect(canManageMembers("admin,member")).toBe(true);
    expect(canManageMembers("member")).toBe(false);
    expect(canManageMembers("guest")).toBe(false);
    // The role isn't known until the members load.
    expect(canManageMembers("")).toBe(false);
  });

  test("only owners can make someone an owner", () => {
    expect(assignableRoles("owner")).toContain("owner");
    expect(assignableRoles("admin")).toEqual(["guest", "member", "admin"]);
    expect(assignableRoles("member")).toEqual([]);
  });

  test("members can leave, and do nothing to others", () => {
    const base = { myRole: "member", ownerCount: 1 };
    expect(memberActions({ ...base, role: "owner", isMe: false })).toEqual(
      NOTHING
    );
    expect(memberActions({ ...base, role: "guest", isMe: false })).toEqual(
      NOTHING
    );
    expect(memberActions({ ...base, role: "member", isMe: true })).toEqual({
      roles: [],
      canRemove: true,
    });
  });

  test("admins manage everyone but owners", () => {
    const base = { myRole: "admin", isMe: false, ownerCount: 2 };
    expect(memberActions({ ...base, role: "owner" })).toEqual(NOTHING);
    expect(memberActions({ ...base, role: "member" })).toEqual({
      roles: ["guest", "member", "admin"],
      canRemove: true,
    });
  });

  test("the only owner can't leave or step down", () => {
    const base = { myRole: "owner", role: "owner", isMe: true };
    expect(memberActions({ ...base, ownerCount: 1 })).toEqual(NOTHING);
    expect(memberActions({ ...base, ownerCount: 2 }).canRemove).toBe(true);
  });

  test("who sees a team only by being on it", () => {
    expect(needsTeamMembership("guest", false)).toBe(true);
    expect(needsTeamMembership("member", false)).toBe(false);
    expect(needsTeamMembership("member", true)).toBe(true);
    expect(needsTeamMembership("admin", true)).toBe(false);
    expect(needsTeamMembership("owner", true)).toBe(false);
  });
});
