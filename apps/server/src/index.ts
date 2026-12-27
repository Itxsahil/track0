import { createHash } from "node:crypto";
import { onError } from "@orpc/server";
import { RPCHandler } from "@orpc/server/fetch";
import { startScheduledJobs } from "@track0/api/jobs";
import { handleMcpRequest, MCP_PATH } from "@track0/api/mcp";
import {
  createPublicApiHandler,
  PUBLIC_API_PREFIX,
  publicApiContext,
} from "@track0/api/public-api";
import { createRateLimiter, rateLimitHeaders } from "@track0/api/rate-limit";
import { appRouter } from "@track0/api/routers/index";
import {
  apiKeyFromHeaders,
  authenticateApiKey,
} from "@track0/api/services/api-keys";
import { attachmentDownloadUrl } from "@track0/api/services/attachments";
import { signInMethods } from "@track0/auth";
import { CLIENT_IP_HEADER } from "@track0/auth/audit";
import type { Server } from "bun";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { createContext } from "./context";
import { db } from "./db";
import { ENV } from "./env.server";
import { githubSettings, mountGitHubRoutes } from "./github";
import type { SocketData } from "./realtime";
import { publish, upgradeToWebSocket, websocket } from "./realtime";
import type { ServerEnv } from "./server-env";
import { auth, mailer } from "./services";
import { storageSettings } from "./storage";
import { mountZeroRoutes } from "./zero";

/** The client's address: the socket's, or X-Forwarded-For behind a proxy. */
function clientIp(request: Request, socketIp: string | undefined) {
  if (ENV.TRUST_PROXY_HEADERS === true) {
    const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0];
    if (forwarded?.trim()) {
      return forwarded.trim();
    }
  }
  return socketIp;
}

const app = new Hono<ServerEnv>();

const webhooksAllowPrivateUrls = ENV.WEBHOOK_ALLOW_PRIVATE_URLS === true;
const DEFAULT_KEY_RATE_LIMIT = 600;
const ANONYMOUS_RATE_LIMIT = 60;
const BEARER = /^Bearer\s+(?<token>\S+)$/iu;

app.use(logger());
app.use(
  "/*",
  cors({
    origin: ENV.CORS_ORIGIN,
    allowMethods: ["GET", "POST", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization"],
    exposeHeaders: [
      "RateLimit-Limit",
      "RateLimit-Remaining",
      "RateLimit-Reset",
      "Retry-After",
    ],
    credentials: true,
  })
);

app.on(["POST", "GET"], "/api/auth/*", (c) => {
  // Better Auth reads the client's address from this header (for its rate
  // limits and the audit log); never trust one the client sent.
  const headers = new Headers(c.req.raw.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (c.env.ip) {
    headers.set(CLIENT_IP_HEADER, c.env.ip);
  }
  return auth.handler(new Request(c.req.raw, { headers }));
});

/** Where a request came from, for the audit log. */
function requestOf(c: {
  env: ServerEnv["Bindings"];
  req: { header: (name: string) => string | undefined };
}) {
  return {
    ip: c.env.ip ?? null,
    userAgent: c.req.header("user-agent") ?? null,
  };
}

mountGitHubRoutes(app);
mountZeroRoutes(app);

export const publicApiHandler = createPublicApiHandler();

export const rpcHandler = new RPCHandler(appRouter, {
  interceptors: [
    onError((error) => {
      console.error(error);
    }),
  ],
});

// Rate limits for the public API and the MCP server: per API key, or per
// address for requests without one. Behind a reverse proxy every address
// is the proxy's, which only affects requests that carry no key.
const keyRateLimit = ENV.API_RATE_LIMIT_PER_MINUTE ?? DEFAULT_KEY_RATE_LIMIT;
const keyLimiter =
  keyRateLimit > 0 ? createRateLimiter({ limit: keyRateLimit }) : null;
const anonymousLimiter =
  keyRateLimit > 0 ? createRateLimiter({ limit: ANONYMOUS_RATE_LIMIT }) : null;

const rateLimit: MiddlewareHandler<ServerEnv> = async (c, next) => {
  if (!(keyLimiter && anonymousLimiter)) {
    await next();
    return;
  }
  const token = BEARER.exec(c.req.header("authorization") ?? "")?.groups?.token;
  // Hash the key: the limiter keeps it in memory, and the hash is enough.
  const result = token
    ? keyLimiter.take(`key:${createHash("sha256").update(token).digest("hex")}`)
    : anonymousLimiter.take(`ip:${c.env.ip ?? "unknown"}`);
  const headers = rateLimitHeaders(result);
  if (!result.allowed) {
    return c.json(
      {
        code: "TOO_MANY_REQUESTS",
        message: `Too many requests. Try again in ${result.retryAfter} s.`,
      },
      429,
      Object.fromEntries(headers)
    );
  }
  await next();
  for (const [name, value] of headers) {
    c.res.headers.set(name, value);
  }
};

app.use(MCP_PATH, rateLimit);
app.use(`${PUBLIC_API_PREFIX}/*`, rateLimit);

// The MCP server, for AI agents. Like the public API, it takes API keys only.
app.all(MCP_PATH, (c) =>
  handleMcpRequest(c.req.raw, {
    db,
    publish,
    github: githubSettings,
    storage: storageSettings,
    webhooksAllowPrivateUrls,
    request: requestOf(c),
  })
);

// The public API signs requests in with API keys only (see publicApiContext).
app.use(`${PUBLIC_API_PREFIX}/*`, async (c, next) => {
  const context = await publicApiContext(
    {
      db,
      publish,
      github: githubSettings,
      storage: storageSettings,
      webhooksAllowPrivateUrls,
      request: requestOf(c),
    },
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
  const context = await createContext({ context: c, request: requestOf(c) });
  const result = await rpcHandler.handle(c.req.raw, {
    prefix: "/rpc",
    context,
  });
  if (result.matched) {
    return c.newResponse(result.response.body, result.response);
  }
  await next();
});

const UUID_PATTERN =
  /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu;

// Images and videos linked from descriptions and comments. track0 checks
// that the caller (a session or an API key) may see the attachment, then
// redirects to a short-lived storage URL, so the bytes, range requests
// included, come straight from the bucket.
app.get("/api/attachments/:id/:filename", async (c) => {
  const id = c.req.param("id");
  if (!UUID_PATTERN.test(id)) {
    return c.text("Not found", 404);
  }
  const key = apiKeyFromHeaders(c.req.raw.headers);
  const keyIdentity = key ? await authenticateApiKey(db, key) : null;
  const session = key
    ? keyIdentity?.session
    : await auth.api.getSession({ headers: c.req.raw.headers });
  if (!session) {
    return c.text("Not found", 404);
  }
  const url = await attachmentDownloadUrl(db, storageSettings, {
    attachmentId: id,
    userId: session.user.id,
    keyWorkspaceId: keyIdentity?.apiKey.workspaceId,
  });
  if (!url) {
    return c.text("Not found", 404);
  }
  c.header("Cache-Control", "private, max-age=300");
  return c.redirect(url, 302);
});

app.get("/", (c) => c.text("OK"));

// The sign-in methods this server offers, for the login page's buttons.
// Public, like the login page itself.
const methods = signInMethods(ENV, mailer.enabled);
app.get("/api/sign-in-methods", (c) => c.json(methods));

// Notifications, cycle rollover and email digests run on timers inside the
// server process.
// `bun --hot` re-runs this module on each edit, so stop the old timer first.
const jobsHolder = globalThis as { stopTrack0Jobs?: () => void };
jobsHolder.stopTrack0Jobs?.();
console.info(
  mailer.enabled
    ? `[email] sending through ${mailer.provider}`
    : "[email] no provider set up: invitation links go to this log"
);
jobsHolder.stopTrack0Jobs = startScheduledJobs(db, publish, {
  mailer,
  appUrl: ENV.CORS_ORIGIN,
  storage: storageSettings,
  webhooksAllowPrivateUrls,
});

export default {
  fetch(request: Request, server: Server<SocketData>) {
    if (new URL(request.url).pathname === "/ws") {
      return upgradeToWebSocket(request, server, auth);
    }
    return app.fetch(request, {
      ip: clientIp(request, server.requestIP(request)?.address),
    });
  },
  websocket,
};
