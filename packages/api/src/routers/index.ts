import type { RouterClient } from "@orpc/server";

import { publicProcedure } from "../index";
import { commentsRouter } from "./comments";
import { cyclesRouter } from "./cycles";
import { issuesRouter } from "./issues";
import { labelsRouter } from "./labels";
import { teamsRouter } from "./teams";
import { workspacesRouter } from "./workspaces";

export const appRouter = {
  healthCheck: publicProcedure.handler(() => "OK"),
  workspaces: workspacesRouter,
  teams: teamsRouter,
  issues: issuesRouter,
  labels: labelsRouter,
  comments: commentsRouter,
  cycles: cyclesRouter,
};
export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
