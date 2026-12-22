import { call, ORPCError } from "@orpc/server";

import type { Context } from "./context";
import { appRouter } from "./routers/index";

export const PRIORITIES = ["none", "urgent", "high", "medium", "low"] as const;
export type PriorityName = (typeof PRIORITIES)[number];

export function priorityName(value: number): PriorityName {
  return PRIORITIES[value] ?? "none";
}

/** A request signed in with an API key, so it has both of these. */
export type KeyContext = Context & {
  apiKey: NonNullable<Context["apiKey"]>;
  session: NonNullable<Context["session"]>;
};

/**
 * Looks up names an agent knows (team keys, state names, people) once per
 * request and turns them into ids.
 */
export function createResolver(context: KeyContext) {
  const { workspaceId } = context.apiKey;
  const options = { context };
  let teams: Promise<{ id: string; key: string; name: string }[]> | undefined;
  let members:
    | Promise<{ id: string; isAgent: boolean; name: string; email: string }[]>
    | undefined;
  const states = new Map<
    string,
    Promise<{ category: string; id: string; name: string }[]>
  >();

  const loadTeams = () => {
    teams ??= call(appRouter.teams.list, { workspaceId }, options);
    return teams;
  };
  const loadMembers = () => {
    members ??= call(appRouter.workspaces.members, { workspaceId }, options);
    return members;
  };
  const loadStates = (teamId: string) => {
    let pending = states.get(teamId);
    if (!pending) {
      pending = call(appRouter.teams.states, { workspaceId, teamId }, options);
      states.set(teamId, pending);
    }
    return pending;
  };

  return {
    workspaceId,
    loadTeams,
    loadMembers,
    loadStates,

    async team(key: string) {
      const match = (await loadTeams()).find(
        (row) => row.key.toLowerCase() === key.trim().toLowerCase()
      );
      if (!match) {
        throw new ORPCError("NOT_FOUND", {
          message: `No team with the key "${key}"`,
        });
      }
      return match;
    },

    async state(teamId: string, name: string) {
      const list = await loadStates(teamId);
      const match = list.find(
        (row) => row.name.toLowerCase() === name.trim().toLowerCase()
      );
      if (!match) {
        throw new ORPCError("BAD_REQUEST", {
          message: `No state "${name}". This team's states: ${list.map((row) => row.name).join(", ")}`,
        });
      }
      return match;
    },

    /** "me", a person's name or email, or null/"unassigned" for nobody. */
    async person(who: string | null) {
      if (who === null || who.trim().toLowerCase() === "unassigned") {
        return null;
      }
      const wanted = who.trim().toLowerCase();
      if (wanted === "me") {
        return context.session.user.id;
      }
      const list = await loadMembers();
      const matches = list.filter(
        (row) =>
          row.name.toLowerCase() === wanted ||
          row.email.toLowerCase() === wanted
      );
      if (matches.length !== 1) {
        throw new ORPCError("BAD_REQUEST", {
          message:
            matches.length === 0
              ? `Nobody called "${who}" in this workspace`
              : `More than one person is called "${who}"; use their email`,
        });
      }
      return matches[0]?.id ?? null;
    },

    async personName(id: string | null) {
      if (!id) {
        return null;
      }
      return (await loadMembers()).find((row) => row.id === id)?.name ?? null;
    },

    issue(identifier: string) {
      return call(
        appRouter.issues.get,
        { workspaceId, identifier: identifier.trim() },
        options
      );
    },
  };
}

export type Resolver = ReturnType<typeof createResolver>;
