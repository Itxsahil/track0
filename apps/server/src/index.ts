import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { startScheduledJobs } from "@track0/api/jobs";
import { handleMcpRequest, MCP_PATH } from "@track0/api/mcp";
import {
  createPublicApiHandler,
  PUBLIC_API_PREFIX,
  publicApiContext,
} from "@track0/api/public-api";
import { appRouter } from "@track0/api/routers/index";
import type { Server } from "bun";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import { createContext } from "./context";
import { ENV } from "./env.server";
import { githubSettings, mountGitHubRoutes } from "./github";
import type { SocketData } from "./realtime";
import { publish, upgradeToWebSocket, websocket } from "./realtime";
import { auth, db, mailer } from "./services";

const app = new Hono();

const webhooksAllowPrivateUrls = ENV.WEBHOOK_ALLOW_PRIVATE_URLS === true;

app.use(logger());
app.use(
  "/*",
  cors({
    origin: ENV.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  })
);

app.on(["POST", "GET"], "/api/auth/*", async (c) => auth.handler(c.req.raw));

mountGitHubRoutes(app);

export const publicApiHandler = createPublicApiHandler();

export const rpcHandler = new RPCHandler(appRouter, {
  interceptors: [
    onError((error) => {
      console.error(error);
    }),
  ],
});

// The MCP server, for AI agents. Like the public API, it takes API keys only.
app.all(MCP_PATH, (c) =>
  handleMcpRequest(c.req.raw, {
    db,
    publish,
    github: githubSettings,
    webhooksAllowPrivateUrls,
  })
);

// The public API signs requests in with API keys only (see publicApiContext).
app.use(`${PUBLIC_API_PREFIX}/*`, async (c, next) => {
  const context = await publicApiContext(
    { db, publish, github: githubSettings, webhooksAllowPrivateUrls },
    c.req.raw.headers
  );
  const result = await publicApiHandler.handle(c.req.raw, {
    prefix: PUBLIC_API_PREFIX,
    context,
  });
  if (result.matched) {
    return c.newResponse(result.response.body, result.response);
  }
  await next();
});

// The web app's own calls, signed in with the session cookie.
app.use("/rpc/*", async (c, next) => {
  const context = await createContext({ context: c });
  const result = await rpcHandler.handle(c.req.raw, {
    prefix: "/rpc",
    context,
  });
  if (result.matched) {
    return c.newResponse(result.response.body, result.response);
  }
  await next();
});

app.get("/", (c) => c.text("OK"));

// Notifications, cycle rollover and email digests run on timers inside the
// server process.
// `bun --hot` re-runs this module on each edit, so stop the old timer first.
const jobsHolder = globalThis as { stopTrack0Jobs?: () => void };
jobsHolder.stopTrack0Jobs?.();
jobsHolder.stopTrack0Jobs = startScheduledJobs(db, publish, {
  mailer,
  appUrl: ENV.CORS_ORIGIN,
  webhooksAllowPrivateUrls,
});

export default {
  fetch(request: Request, server: Server<SocketData>) {
    if (new URL(request.url).pathname === "/ws") {
      return upgradeToWebSocket(request, server);
    }
    return app.fetch(request);
  },
  websocket,
};
