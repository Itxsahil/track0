/** The teams in the first list that are missing from the second. */
export function lostTeams<T extends { id: string }>(
  before: readonly T[],
  after: readonly T[]
): T[] {
  const left = new Set(after.map((team) => team.id));
  return before.filter((team) => !left.has(team.id));
}

/** Whether a path is one of a team's pages, or one of its issues (ENG-12). */
export function isTeamPath(pathname: string, slug: string, teamKey: string) {
  const [workspace, section, name = ""] = pathname.split("/").slice(1);
  if (workspace !== slug) {
    return false;
  }
  const key = teamKey.toUpperCase();
  if (section === "team") {
    return name.toUpperCase() === key;
  }
  return (
    section === "issue" &&
    name.slice(0, name.lastIndexOf("-")).toUpperCase() === key
  );
}
