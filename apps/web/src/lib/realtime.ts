"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { RealtimeEvent } from "@track0/api/realtime";
import { useEffect } from "react";

import { orpc } from "@/utils/orpc";

const MAX_RETRY_DELAY_MS = 30_000;

function isRealtimeEvent(value: unknown): value is RealtimeEvent {
  return (
    typeof value === "object" &&
    value !== null &&
    "entity" in value &&
    "action" in value
  );
}

/**
 * Keeps this tab in sync with changes made elsewhere: each event names
 * what changed, and the matching queries refetch.
 */
/** The server closes with this when the workspace's sign-in rules change. */
const CLOSE_SIGN_IN = 4401;

export function useRealtime(workspaceId: string) {
  const queryClient = useQueryClient();

  useEffect(() => {
    const serverUrl = process.env.NEXT_PUBLIC_SERVER_URL;
    if (!serverUrl) {
      return;
    }
    const url = new URL("/ws", serverUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("workspaceId", workspaceId);

    let socket: WebSocket | undefined;
    let retryDelay = 1000;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;

    const refetch = (event: RealtimeEvent) => {
      switch (event.entity) {
        case "issue":
          queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
          // Cycle and project progress count issues, so they change too.
          queryClient.invalidateQueries({ queryKey: orpc.cycles.key() });
          queryClient.invalidateQueries({ queryKey: orpc.projects.key() });
          break;
        case "comment":
          queryClient.invalidateQueries({ queryKey: orpc.comments.key() });
          break;
        case "label":
          queryClient.invalidateQueries({ queryKey: orpc.labels.key() });
          queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
          break;
        case "team":
          queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
          break;
        case "cycle":
          queryClient.invalidateQueries({ queryKey: orpc.cycles.key() });
          break;
        case "project":
          queryClient.invalidateQueries({ queryKey: orpc.projects.key() });
          break;
        case "view":
          queryClient.invalidateQueries({ queryKey: orpc.views.key() });
          break;
        case "field":
          // Removing an option or a field also clears it from issues.
          queryClient.invalidateQueries({ queryKey: orpc.issues.key() });
          queryClient.invalidateQueries({ queryKey: orpc.fields.key() });
          break;
        case "member":
          queryClient.invalidateQueries({ queryKey: orpc.workspaces.key() });
          queryClient.invalidateQueries({ queryKey: orpc.agents.key() });
          queryClient.invalidateQueries({ queryKey: ["invitations"] });
          // A new role can change which teams its person sees.
          queryClient.invalidateQueries({ queryKey: orpc.teams.key() });
          break;
        case "notification":
          queryClient.invalidateQueries({
            queryKey: orpc.notifications.key(),
          });
          break;
        default:
          break;
      }
    };

    const connect = () => {
      socket = new WebSocket(url);
      socket.addEventListener("open", () => {
        // Events sent while disconnected are lost, so catch up on reconnect.
        if (retryDelay > 1000) {
          queryClient.invalidateQueries();
        }
        retryDelay = 1000;
      });
      socket.addEventListener("message", (message) => {
        try {
          const parsed: unknown = JSON.parse(String(message.data));
          if (isRealtimeEvent(parsed)) {
            refetch(parsed);
          }
        } catch {
          // Ignore anything that isn't an event.
        }
      });
      socket.addEventListener("close", (event) => {
        if (stopped) {
          return;
        }
        // The workspace's sign-in rules no longer allow this session.
        if (event.code === CLOSE_SIGN_IN) {
          queryClient.invalidateQueries({
            queryKey: orpc.workspaces.access.key(),
          });
        }
        retryTimer = setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY_MS);
      });
    };
    connect();

    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      socket?.close();
    };
  }, [queryClient, workspaceId]);
}
