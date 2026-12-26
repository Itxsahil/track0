import { ORPCError } from "@orpc/server";
import {
  completeGitHubInstallation,
  handleGitHubWebhook,
  verifyWebhookSignature,
} from "@track0/api/services/github";
import { recordAudit } from "@track0/db/audit";
import type { Hono } from "hono";
import { db } from "./db";
import { ENV } from "./env.server";
import { publish } from "./realtime";
import type { ServerEnv } from "./server-env";
import { auth } from "./services";

/** The GitHub App settings, or undefined when the server has none. */
export const githubSettings =
  ENV.GITHUB_APP_SLUG &&
  ENV.GITHUB_APP_CLIENT_ID &&
  ENV.GITHUB_APP_CLIENT_SECRET &&
  ENV.GITHUB_WEBHOOK_SECRET
    ? {
        GITHUB_APP_SLUG: ENV.GITHUB_APP_SLUG,
        GITHUB_APP_CLIENT_ID: ENV.GITHUB_APP_CLIENT_ID,
        GITHUB_APP_CLIENT_SECRET: ENV.GITHUB_APP_CLIENT_SECRET,
        GITHUB_WEBHOOK_SECRET: ENV.GITHUB_WEBHOOK_SECRET,
        stateSecret: ENV.BETTER_AUTH_SECRET,
      }
    : undefined;

/**
 * GitHub's two calls into track0: the redirect after someone installs the
 * app (its "Callback URL"), and webhook deliveries.
 */
export function mountGitHubRoutes(app: Hono<ServerEnv>) {
  app.get("/api/github/setup", async (c) => {
    const settings = githubSettings;
    const installationId = Number(c.req.query("installation_id"));
    const code = c.req.query("code");
    const state = c.req.query("state");
    if (!(settings && code && state && Number.isSafeInteger(installationId))) {
      return c.text("This GitHub connection link is incomplete.", 400);
    }
    try {
      const session = await auth.api.getSession({
        headers: c.req.raw.headers,
      });
      const result = await completeGitHubInstallation(db, {
        config: settings,
        secret: settings.stateSecret,
        installationId,
        code,
        signedInUserId: session?.user.id ?? null,
        state,
      });
      if (session) {
        await recordAudit(db, {
          workspaceId: result.workspaceId,
          action: "integration.github_connected",
          actor: { id: session.user.id, name: session.user.name },
          target: {
            type: "github_installation",
            id: String(installationId),
            name: result.accountLogin,
          },
          request: {
            ip: c.env.ip ?? null,
            userAgent: c.req.header("user-agent") ?? null,
          },
        });
      }
      const back = new URL(
        `/${result.slug}/settings/integrations?github=connected`,
        ENV.CORS_ORIGIN
      );
      return c.redirect(back.toString());
    } catch (error) {
      console.error("[github] setup failed", error);
      // Only our own messages reach the browser; anything else (a database
      // or network error) stays in the server log.
      if (error instanceof ORPCError && error.code === "BAD_REQUEST") {
        return c.text(error.message, 400);
      }
      return c.text("Connecting GitHub failed. Try again.", 500);
    }
  });

  app.post("/api/github/webhook", async (c) => {
    const settings = githubSettings;
    if (!settings) {
      return c.text("GitHub isn't set up on this server", 404);
    }
    const body = await c.req.text();
    if (
      !verifyWebhookSignature(
        settings.GITHUB_WEBHOOK_SECRET,
        body,
        c.req.header("x-hub-signature-256")
      )
    ) {
      return c.text("Bad signature", 401);
    }
    const event = c.req.header("x-github-event") ?? "";
    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return c.text("Body isn't JSON", 400);
    }
    const result = await handleGitHubWebhook(db, event, payload);
    if (result) {
      for (const id of result.issueIds) {
        publish(result.workspaceId, {
          entity: "issue",
          action: "updated",
          id,
          actorId: null,
        });
      }
    }
    return c.text("ok");
  });
}
