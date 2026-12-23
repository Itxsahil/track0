import type { RouterClient } from "@orpc/server";
import { publicProcedure } from "../index";
import { agentsRouter } from "./agents";
import { apiKeysRouter } from "./api-keys";
import { attachmentsRouter } from "./attachments";
import { auditLogRouter } from "./audit-log";
import { automationsRouter } from "./automations";
import { commentsRouter } from "./comments";
import { cyclesRouter } from "./cycles";
import { fieldsRouter } from "./fields";
import { importsRouter } from "./imports";
import { insightsRouter } from "./insights";
import { integrationsRouter } from "./integrations";
import { issuesRouter } from "./issues";
import { labelsRouter } from "./labels";
import { notificationsRouter } from "./notifications";
import { projectsRouter } from "./projects";
import { teamsRouter } from "./teams";
import { triageRouter } from "./triage";
import { viewsRouter } from "./views";
import { webhooksRouter } from "./webhooks";
import { workspacesRouter } from "./workspaces";

export const appRouter = {
  healthCheck: publicProcedure.handler(() => "OK"),
  workspaces: workspacesRouter,
  teams: teamsRouter,
  triage: triageRouter,
  issues: issuesRouter,
  attachments: attachmentsRouter,
  labels: labelsRouter,
  comments: commentsRouter,
  cycles: cyclesRouter,
  projects: projectsRouter,
  notifications: notificationsRouter,
  views: viewsRouter,
  integrations: integrationsRouter,
  imports: importsRouter,
  apiKeys: apiKeysRouter,
  agents: agentsRouter,
  webhooks: webhooksRouter,
  fields: fieldsRouter,
  auditLog: auditLogRouter,
  automations: automationsRouter,
  insights: insightsRouter,
};
export type AppRouter = typeof appRouter;
export type AppRouterClient = RouterClient<typeof appRouter>;
