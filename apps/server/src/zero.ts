import {
  createZeroDbProvider,
  handleZeroMutate,
  handleZeroQuery,
} from "@track0/api/zero";
import {
  createZeroToken,
  verifyZeroToken,
  zeroTokenKey,
} from "@track0/api/zero-token";
import type { Hono } from "hono";
import { db } from "./db";
import { ENV } from "./env.server";
import { publish } from "./realtime";
import type { ServerEnv } from "./server-env";
import { auth } from "./services";

const BEARER = /^Bearer\s+(?<token>\S+)$/iu;
const key = zeroTokenKey(ENV.BETTER_AUTH_SECRET);
const dbProvider = createZeroDbProvider(db);

/** Who a zero-cache request is for, from the token it passes on. */
function holderFromRequest(request: Request) {
  const token = BEARER.exec(request.headers.get("authorization") ?? "")?.groups
    ?.token;
  return token ? verifyZeroToken(key, token) : null;
}

/**
 * Routes for Zero, the sync engine that keeps a copy of issues in the
 * browser. The web app gets a sync token here with its session cookie;
 * zero-cache calls /zero/query and /zero/mutate with that token.
 */
export function mountZeroRoutes(app: Hono<ServerEnv>) {
  app.get("/zero/token", async (c) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
      return c.json({ code: "UNAUTHORIZED", message: "Sign in first" }, 401);
    }
    c.header("Cache-Control", "no-store");
    return c.json(
      createZeroToken(key, {
        userId: session.user.id,
        signInMethod: session.session.signInMethod,
      })
    );
  });

  app.post("/zero/query", async (c) => {
    const holder = holderFromRequest(c.req.raw);
    if (!holder) {
      // zero-cache tells the browser to fetch a fresh token and reconnect.
      return c.json({ code: "UNAUTHORIZED", message: "Invalid token" }, 401);
    }
    return c.json(await handleZeroQuery(c.req.raw, holder, db));
  });

  app.post("/zero/mutate", async (c) => {
    const holder = holderFromRequest(c.req.raw);
    if (!holder) {
      return c.json({ code: "UNAUTHORIZED", message: "Invalid token" }, 401);
    }
    return c.json(
      await handleZeroMutate(c.req.raw, holder, dbProvider, publish)
    );
  });
}
