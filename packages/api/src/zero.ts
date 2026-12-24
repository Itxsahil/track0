import { mustGetQuery } from "@rocicorp/zero";
import { handleQueryRequest } from "@rocicorp/zero/server";
import type { ZeroContext } from "@track0/zero";
import { queries, schema } from "@track0/zero";

/**
 * The endpoint zero-cache calls on the browser's behalf: /zero/query turns
 * a named query into the ZQL zero-cache runs. It runs for the user the
 * sync token names, never for anyone the request claims to be.
 */

export function handleZeroQuery(request: Request, userId: string) {
  const ctx: ZeroContext = { userId };
  return handleQueryRequest({
    request,
    schema,
    userID: userId,
    handler: (name, args) => mustGetQuery(queries, name).fn({ args, ctx }),
  });
}
