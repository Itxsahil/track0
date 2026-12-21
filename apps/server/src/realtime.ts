import type { Publish, RealtimeEvent } from "@track0/api/realtime";
import { isMember } from "@track0/api/services/workspaces";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";

import { ENV } from "./env.server";
import { auth, db } from "./services";

export interface SocketData {
  userId: string;
  workspaceId: string;
}

type Socket = ServerWebSocket<SocketData>;

/**
 * Open sockets by workspace. This lives in one process, which is enough
 * for a single server; running several servers needs a shared channel
 * such as Redis pub/sub so an event reaches sockets on every server.
 */
const socketsByWorkspace = new Map<string, Set<Socket>>();

export const publish: Publish = (workspaceId, event: RealtimeEvent) => {
  const sockets = socketsByWorkspace.get(workspaceId);
  if (!sockets) {
    return;
  }
  const message = JSON.stringify(event);
  for (const socket of sockets) {
    socket.send(message);
  }
};

export const websocket: WebSocketHandler<SocketData> = {
  open(socket) {
    const { workspaceId } = socket.data;
    let sockets = socketsByWorkspace.get(workspaceId);
    if (!sockets) {
      sockets = new Set();
      socketsByWorkspace.set(workspaceId, sockets);
    }
    sockets.add(socket);
  },
  close(socket) {
    const { workspaceId } = socket.data;
    const sockets = socketsByWorkspace.get(workspaceId);
    sockets?.delete(socket);
    if (sockets?.size === 0) {
      socketsByWorkspace.delete(workspaceId);
    }
  },
  message() {
    // Clients only listen; anything they send is ignored.
  },
};

/**
 * Upgrades GET /ws?workspaceId=… to a WebSocket for a signed-in member.
 * Browsers don't apply CORS to WebSockets and send cookies along, so the
 * Origin header is checked here to stop other sites opening a socket with
 * a visitor's session.
 */
export async function upgradeToWebSocket(
  request: Request,
  server: Server<SocketData>
): Promise<Response | undefined> {
  if (request.headers.get("origin") !== ENV.CORS_ORIGIN) {
    return new Response("Forbidden origin", { status: 403 });
  }
  const workspaceId = new URL(request.url).searchParams.get("workspaceId");
  if (!workspaceId) {
    return new Response("workspaceId is required", { status: 400 });
  }
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return new Response("Unauthorized", { status: 401 });
  }
  if (!(await isMember(db, workspaceId, session.user.id))) {
    return new Response("Workspace not found", { status: 404 });
  }
  const upgraded = server.upgrade(request, {
    data: { userId: session.user.id, workspaceId },
  });
  return upgraded ? undefined : new Response("Upgrade failed", { status: 400 });
}
