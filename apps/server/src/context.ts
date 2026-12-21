import type { Context as ApiContext } from "@track0/api/context";
import type { Context as HonoContext } from "hono";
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
  };
}

export type Context = Awaited<ReturnType<typeof createContext>>;
