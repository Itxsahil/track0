"use client";

import {
  useConnectionState,
  ZeroContext as ZeroInstanceContext,
  ZeroProvider,
} from "@rocicorp/zero/react";
import { useQuery } from "@tanstack/react-query";
import type { ZeroContext } from "@track0/zero";
import { mutators, schema } from "@track0/zero";
import { createContext, use, useCallback, useEffect, useMemo } from "react";

import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { getServerUrl } from "@/lib/server-url";

/**
 * Zero keeps a copy of your issues in the browser and keeps it in sync,
 * so lists and boards render from it at once instead of waiting on the
 * API. It's on when NEXT_PUBLIC_ZERO_URL points at a zero-cache; without
 * one, pages load from the API as before.
 */

/**
 * zero-cache's address: NEXT_PUBLIC_ZERO_URL, which is either a full URL
 * or a path on this page's own address (/sync, behind the same proxy).
 * Undefined while rendering on the server, and when sync is off.
 */
function zeroUrl(): string | undefined {
  // Written out in full so Next.js inlines it into the browser bundle.
  const configured = process.env.NEXT_PUBLIC_ZERO_URL;
  if (!configured) {
    return;
  }
  if (!configured.startsWith("/")) {
    return configured;
  }
  return typeof window === "undefined"
    ? undefined
    : new URL(configured, window.location.origin).toString();
}

const ZERO_URL = zeroUrl();

/** Ask for a new token this long before the old one runs out. */
const REFRESH_MARGIN_MS = 10 * 60 * 1000;

interface ZeroToken {
  expiresAt: number;
  token: string;
}

function isZeroToken(value: unknown): value is ZeroToken {
  return (
    typeof value === "object" &&
    value !== null &&
    "token" in value &&
    typeof value.token === "string" &&
    "expiresAt" in value &&
    typeof value.expiresAt === "number"
  );
}

async function fetchZeroToken(): Promise<ZeroToken> {
  const response = await fetch(`${getServerUrl()}/zero/token`, {
    credentials: "include",
  });
  if (!response.ok) {
    throw new Error(`Sync sign-in failed (${response.status})`);
  }
  const body: unknown = await response.json();
  if (!isZeroToken(body)) {
    throw new Error("Sync sign-in returned an unexpected answer");
  }
  return body;
}

/**
 * The token that signs this tab in to zero-cache. Call it early (the
 * workspace layout does), so it loads alongside the session rather than
 * after it.
 */
export function useZeroToken(userId: string | undefined) {
  return useQuery({
    queryKey: ["zero-token", userId],
    queryFn: fetchZeroToken,
    enabled: Boolean(ZERO_URL && userId),
    // Without sync the app still works, so don't retry or toast. After a
    // failure sync stays off until the page is loaded again: turning it on
    // later would remount the page and lose anything being typed.
    retry: false,
    retryOnMount: false,
    refetchOnWindowFocus: ({ state }) => state.data !== undefined,
    refetchOnReconnect: ({ state }) => state.data !== undefined,
    meta: { silent: true },
    staleTime: ({ state }) =>
      state.data
        ? Math.max(state.data.expiresAt - Date.now() - REFRESH_MARGIN_MS, 0)
        : 0,
    refetchInterval: ({ state }) =>
      state.data
        ? Math.max(state.data.expiresAt - Date.now() - REFRESH_MARGIN_MS, 1000)
        : false,
  });
}

const SyncContext = createContext(false);

/** True when this page can read from Zero; false means use the API. */
export function useSyncEnabled() {
  return use(SyncContext);
}

/** Fetches a fresh token when zero-cache says the current one is refused. */
function TokenRefresher({ onExpired }: { onExpired: () => void }) {
  const state = useConnectionState();
  useEffect(() => {
    if (state.name === "needs-auth") {
      onExpired();
    }
  }, [state.name, onExpired]);
  return null;
}

/**
 * Connects to zero-cache once the sync token is in. If there's no
 * zero-cache, or the token can't be had, the children render without
 * Zero and every page uses the API.
 */
export function SyncProvider({
  userId,
  children,
}: {
  userId: string;
  children: React.ReactNode;
}) {
  const token = useZeroToken(userId);
  const context = useMemo<ZeroContext>(() => ({ userId }), [userId]);
  const { refetch } = token;
  const refresh = useCallback(() => {
    refetch();
  }, [refetch]);

  if (!(ZERO_URL && token.data)) {
    return <SyncContext value={false}>{children}</SyncContext>;
  }

  return (
    <ZeroProvider
      auth={token.data.token}
      cacheURL={ZERO_URL}
      context={context}
      mutators={mutators}
      schema={schema}
      userID={userId}
    >
      <TokenRefresher onExpired={refresh} />
      <SyncContext value>{children}</SyncContext>
    </ZeroProvider>
  );
}

/**
 * True until the first try for a token ends, so the layout can wait for it.
 * Only the first: a query without data is "pending" again on every later
 * try, and waiting then would unmount the page, whose remount asks for a
 * token again, without end.
 */
export function useSyncPending(userId: string | undefined) {
  const token = useZeroToken(userId);
  return Boolean(ZERO_URL && userId) && !token.isFetched;
}

/**
 * Deleting the copy waits for this page's other tabs to let go of it.
 * They do so at once, but don't keep someone who signed out waiting on a
 * tab that hangs.
 */
const DELETE_TIMEOUT_MS = 3000;

/** Resolves once Zero has deleted its copy, or after the timeout. */
async function deleteSyncedCopy(zero: { delete: () => Promise<unknown> }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, DELETE_TIMEOUT_MS);
  });
  try {
    await Promise.race([zero.delete(), timeout]);
  } catch {
    // Signing out already worked, and what's left can't sync again without
    // signing in. The delete runs again on this person's next sign-out.
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Signs out, then deletes the synced copy of your issues from this
 * browser, so the next person to use it can't read them in the browser's
 * storage. Without sync there's nothing to delete.
 */
export function useSignOut() {
  const zero = use(ZeroInstanceContext);
  return useCallback(async () => {
    const result = await authClient.signOut().catch((error: unknown) => ({
      error: { message: error instanceof Error ? error.message : undefined },
    }));
    if (result.error) {
      toast.error(result.error.message ?? "Couldn't sign out");
      return;
    }
    if (zero) {
      await deleteSyncedCopy(zero);
    }
    window.location.assign("/");
  }, [zero]);
}
