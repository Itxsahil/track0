import type { TeamAccess } from "@track0/api/access";
import { loadTeamAccess } from "@track0/api/access";
import type { Publish, RealtimeEvent } from "@track0/api/realtime";
import {
  canReceive,
  resolveAudience,
  wireEvent,
} from "@track0/api/realtime-audience";
import { getMemberRole, isMember } from "@track0/api/services/workspaces";
import type { Auth } from "@track0/auth";
import {
  allowedSignInMethods,
  isSignInMethodAllowed,
} from "@track0/auth/sign-in-method";
import type { Server, ServerWebSocket, WebSocketHandler } from "bun";

import { db } from "./db";
import { ENV } from "./env.server";

export interface SocketData {
  /** What this person can see, cached for ACCESS_TTL_MS. */
  access?: { loadedAt: number; value: TeamAccess };
  /** How the session signed in, checked against the workspace's rules. */
  signInMethod: string | null;
  userId: string;
  workspaceId: string;
}

type Socket = ServerWebSocket<SocketData>;

/**
 * How long a socket trusts its cached team access. Team and member
 * changes clear it at once; this bounds anything else, such as a change
 * made straight in the database.
 */
const ACCESS_TTL_MS = 30_000;
/** Closes a socket whose person left the workspace. */
const CLOSE_REMOVED = 4403;
/** The workspace's sign-in rules don't allow this session any more. */
const CLOSE_SIGN_IN = 4401;

/**
 * Open sockets by workspace. This lives in one process, which is enough
 * for a single server; running several servers needs a shared channel
 * such as Redis pub/sub so an event reaches sockets on every server.
 *
 * `bun --hot` re-runs this module on each edit but keeps the sockets open,
 * so the list is kept across reloads. Otherwise open tabs would stay
 * connected and never hear another event.
 */
const socketsHolder = globalThis as {
  track0Sockets?: Map<string, Set<Socket>>;
};
socketsHolder.track0Sockets ??= new Map();
const socketsByWorkspace = socketsHolder.track0Sockets;

/** This socket's team access, reloaded when stale; null once removed. */
async function accessOf(socket: Socket): Promise<TeamAccess | null> {
  const cached = socket.data.access;
  if (cached && Date.now() - cached.loadedAt < ACCESS_TTL_MS) {
    return cached.value;
  }
  const { workspaceId, userId, signInMethod } = socket.data;
  const role = await getMemberRole(db, workspaceId, userId);
  if (!role) {
    socket.close(CLOSE_REMOVED, "No longer a member of this workspace");
    return null;
  }
  const allowed = await allowedSignInMethods(db, workspaceId);
  if (!isSignInMethodAllowed(allowed, signInMethod)) {
    socket.close(
      CLOSE_SIGN_IN,
      "This workspace asks you to sign in another way"
    );
    return null;
  }
  const value = await loadTeamAccess(db, workspaceId, userId, role);
  socket.data.access = { loadedAt: Date.now(), value };
  return value;
}

async function deliver(workspaceId: string, event: RealtimeEvent) {
  const sockets = socketsByWorkspace.get(workspaceId);
  if (!sockets || sockets.size === 0) {
    return;
  }
  // A team or member change can change who sees what: reload access.
  if (event.entity === "team" || event.entity === "member") {
    for (const socket of sockets) {
      socket.data.access = undefined;
    }
  }
  const audience = await resolveAudience(db, workspaceId, event);
  const message = wireEvent(event);
  await Promise.all(
    [...sockets].map(async (socket) => {
      const access = await accessOf(socket);
      if (access && canReceive(audience, socket.data.userId, access)) {
        socket.send(message);
      }
    })
  );
}

/**
 * Sends an event to the open tabs that may see it: a team's issues only
 * to people who can see that team, an inbox only to its person.
 */
export const publish: Publish = (workspaceId, event) => {
  deliver(workspaceId, event).catch((error: unknown) => {
    console.error("[realtime] could not deliver an event", error);
  });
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
  server: Server<SocketData>,
  auth: Auth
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
  const signInMethod = session.session.signInMethod ?? null;
  const allowed = await allowedSignInMethods(db, workspaceId);
  if (!isSignInMethodAllowed(allowed, signInMethod)) {
    return new Response("Sign in another way", { status: 403 });
  }
  const upgraded = server.upgrade(request, {
    data: { userId: session.user.id, workspaceId, signInMethod },
  });
  return upgraded ? undefined : new Response("Upgrade failed", { status: 400 });
}
