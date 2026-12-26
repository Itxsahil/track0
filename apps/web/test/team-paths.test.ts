import { describe, expect, test } from "bun:test";

import { isTeamPath, lostTeams } from "../src/lib/team-paths";

describe("losing a team", () => {
  test("finds the teams that are gone", () => {
    const eng = { id: "1" };
    const ops = { id: "2" };
    expect(lostTeams([eng, ops], [ops])).toEqual([eng]);
    expect(lostTeams([eng], [eng, ops])).toEqual([]);
  });

  test("knows a team's pages and issues from everyone else's", () => {
    expect(isTeamPath("/acme/team/ENG", "acme", "ENG")).toBe(true);
    expect(isTeamPath("/acme/team/eng/cycles/3", "acme", "ENG")).toBe(true);
    expect(isTeamPath("/acme/issue/ENG-2", "acme", "ENG")).toBe(true);
    expect(isTeamPath("/acme/issue/ENGX-2", "acme", "ENG")).toBe(false);
    expect(isTeamPath("/acme/team/OPS", "acme", "ENG")).toBe(false);
    expect(isTeamPath("/other/team/ENG", "acme", "ENG")).toBe(false);
    expect(isTeamPath("/acme/my-issues", "acme", "ENG")).toBe(false);
  });
});
