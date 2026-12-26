import type { Context as ApiContext } from "@track0/api/context";
import type { Context as HonoContext } from "hono";
import { db } from "./db";
import { ENV } from "./env.server";
import { githubSettings } from "./github";
import { publish } from "./realtime";
import { auth } from "./services";
import { storageSettings } from "./storage";

export interface CreateContextOptions {
  context: HonoContext;
  /** Where the request came from, for the audit log. */
  request?: ApiContext["request"];
}

export async function createContext({
  context,
  request,
}: CreateContextOptions): Promise<ApiContext> {
  const session = await auth.api.getSession({
    headers: context.req.raw.headers,
  });
  return {
    db,
    publish,
    session,
    request,
    github: githubSettings,
    storage: storageSettings,
    webhooksAllowPrivateUrls: ENV.WEBHOOK_ALLOW_PRIVATE_URLS === true,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
