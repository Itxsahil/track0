import type { Context as ApiContext } from "@track0/api/context";
import type { Context as HonoContext } from "hono";
import { ENV } from "./env.server";
import { githubSettings } from "./github";
import { publish } from "./realtime";
import { auth, db } from "./services";

export interface CreateContextOptions {
  context: HonoContext;
}

export async function createContext({
  context,
}: CreateContextOptions): Promise<ApiContext> {
  const session = await auth.api.getSession({
    headers: context.req.raw.headers,
  });
  return {
    db,
    publish,
    session,
    github: githubSettings,
    webhooksAllowPrivateUrls: ENV.WEBHOOK_ALLOW_PRIVATE_URLS === true,
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
