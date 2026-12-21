import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";
import { startScheduledJobs } from "@track0/api/jobs";
import { appRouter } from "@track0/api/routers/index";
import type { Server } from "bun";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";

import { createContext } from "./context";
import { ENV } from "./env.server";
import { mountGitHubRoutes } from "./github";
import type { SocketData } from "./realtime";
import { publish, upgradeToWebSocket, websocket } from "./realtime";
import { auth, db, mailer } from "./services";

const app = new Hono();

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

export const apiHandler = new OpenAPIHandler(appRouter, {
  plugins: [
    new OpenAPIReferencePlugin({
      schemaConverters: [new ZodToJsonSchemaConverter()],
    }),
  ],
  interceptors: [
    onError((error) => {
      console.error(error);
    }),
  ],
});

export const rpcHandler = new RPCHandler(appRouter, {
  interceptors: [
    onError((error) => {
      console.error(error);
    }),
  ],
});

app.use("/*", async (c, next) => {
  const context = await createContext({ context: c });

  const rpcResult = await rpcHandler.handle(c.req.raw, {
    prefix: "/rpc",
    context,
  });

  if (rpcResult.matched) {
    return c.newResponse(rpcResult.response.body, rpcResult.response);
  }

  const apiResult = await apiHandler.handle(c.req.raw, {
    prefix: "/api-reference",
    context,
  });

  if (apiResult.matched) {
    return c.newResponse(apiResult.response.body, apiResult.response);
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
