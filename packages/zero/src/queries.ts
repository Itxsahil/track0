import { createBuilder, defineQueries, defineQuery } from "@rocicorp/zero";
import { z } from "zod";

import "./context";
import { teamVisibleTo } from "./permissions";
import { schema } from "./schema";

export const zql = createBuilder(schema);

const workspaceArgs = z.object({ workspaceId: z.string().min(1) });

/**
 * Every query the browser may ask zero-cache for. The API runs the same
 * definitions with the verified user, so permissions live here: a query
 * returns only rows the user may see, and nothing for a workspace they
 * aren't in.
 */
export const queries = defineQueries({
  teams: {
    /** The teams someone can see in a workspace, with their states. */
    visible: defineQuery(workspaceArgs, ({ args, ctx }) =>
      zql.team
        .where("workspaceId", args.workspaceId)
        .where(teamVisibleTo(ctx.userId))
        .related("states", (states) => states.orderBy("position", "asc"))
        .orderBy("name", "asc")
    ),
  },
});
