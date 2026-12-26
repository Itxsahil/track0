import { createAuth } from "@track0/auth";
import { createMailer } from "@track0/email";

import { db } from "./db";
import { ENV } from "./env.server";
import { publish } from "./realtime";

export const mailer = createMailer(ENV);
export const auth = createAuth(ENV, db, mailer, [], (change) => {
  // Members change through Better Auth, not the API, so open tabs are
  // told here.
  publish(change.workspaceId, {
    entity: "member",
    action: change.action,
    id: change.id,
    actorId: change.actorId,
  });
});
