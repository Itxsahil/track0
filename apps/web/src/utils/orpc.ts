import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { createTanstackQueryUtils } from "@orpc/tanstack-query";
import {
  environmentManager,
  QueryCache,
  QueryClient,
} from "@tanstack/react-query";
import type { AppRouterClient } from "@track0/api/routers/index";
import { toast } from "sonner";
import { getServerUrl } from "@/lib/server-url";
import { isSignInMethodError } from "@/lib/sign-in-labels";

const MAX_RETRIES = 3;

/**
 * Retries network and server failures, but not answers like NOT_FOUND or
 * FORBIDDEN: asking again won't change them, and the page should say so
 * at once rather than spin for several seconds.
 */
function shouldRetry(failureCount: number, error: unknown) {
  const clientError =
    error instanceof ORPCError && error.status >= 400 && error.status < 500;
  return !clientError && failureCount < MAX_RETRIES;
}

export function createQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: shouldRetry } },
    queryCache: new QueryCache({
      onError: (error, query) => {
        // Queries that handle their own failure, such as the sync token.
        if (query.meta?.silent) {
          return;
        }
        // The workspace's sign-in rules changed: the layout asks again and
        // offers to sign in another way, so no message for each query.
        if (isSignInMethodError(error)) {
          browserQueryClient?.invalidateQueries({
            queryKey: orpc.workspaces.access.key(),
          });
          return;
        }
        toast.error(`Error: ${error.message}`, {
          action: {
            label: "retry",
            onClick: () => {
              query.invalidate();
            },
          },
        });
      },
    }),
  });
}

let browserQueryClient: QueryClient | undefined;

export function getQueryClient() {
  if (environmentManager.isServer()) {
    return createQueryClient();
  }

  browserQueryClient ??= createQueryClient();
  return browserQueryClient;
}

export const link = new RPCLink({
  url: `${getServerUrl()}/rpc`,
  fetch(url, options) {
    return globalThis.fetch(url, {
      ...options,
      credentials: "include",
    });
  },
  headers: async () => {
    if (typeof window !== "undefined") {
      return {};
    }

    const { headers } = await import("next/headers");
    return Object.fromEntries(await headers());
  },
});

export const client: AppRouterClient = createORPCClient(link);

export const orpc = createTanstackQueryUtils(client);
