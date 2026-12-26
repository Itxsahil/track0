import { useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { toast } from "sonner";

import { isTeamPath, lostTeams } from "@/lib/team-paths";
import type { Team } from "@/lib/types";
import { orpc } from "@/utils/orpc";

/** Queries that can hold a team's issues or anything made from them. */
const TEAM_DATA = [
  orpc.issues.key(),
  orpc.comments.key(),
  orpc.cycles.key(),
  orpc.projects.key(),
  orpc.fields.key(),
  orpc.triage.key(),
  orpc.views.key(),
  orpc.insights.key(),
  orpc.notifications.key(),
];

/**
 * When the signed-in person loses sight of a team (removed from it, or it
 * went private), moves them off its pages and forgets what this tab had
 * loaded, so its issues don't stay on screen or come back with the Back
 * button. The server already refuses them; this is about what's open.
 */
export function useLeaveLostTeams(
  workspace: { id: string; slug: string },
  teams: Team[] | undefined
) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const pathname = usePathname();
  const seen = useRef<{ teams: Team[]; workspaceId: string } | null>(null);
  /** Teams just lost whose data this tab still has to forget. */
  const forgetting = useRef<Team[]>([]);

  useEffect(() => {
    if (!teams) {
      return;
    }
    const before = seen.current;
    seen.current = { teams, workspaceId: workspace.id };
    if (before?.workspaceId === workspace.id) {
      forgetting.current.push(...lostTeams(before.teams, teams));
    }
    if (forgetting.current.length === 0) {
      return;
    }
    const openTeam = forgetting.current.find((team) =>
      isTeamPath(pathname, workspace.slug, team.key)
    );
    if (openTeam) {
      // Leave first: this runs again on the next page, and forgets there.
      // Forgetting now would make the page being left load it all again.
      toast.info(`You no longer have access to ${openTeam.name}`, {
        id: `lost-team-${openTeam.id}`,
      });
      router.replace(`/${workspace.slug}/my-issues`);
      return;
    }
    forgetting.current = [];
    for (const queryKey of TEAM_DATA) {
      queryClient.resetQueries({ queryKey });
    }
  }, [teams, workspace.id, workspace.slug, pathname, queryClient, router]);
}
