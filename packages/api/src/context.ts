import type { Session } from "@track0/auth";
import type { Database } from "@track0/db";

import type { Publish } from "./realtime";
import type { GitHubConfig } from "./services/github";
import type { StorageSettings } from "./storage";

export interface Context {
  /**
   * Set when the request came in with an API key: the key only works in
   * the workspace it belongs to.
   */
  apiKey?: { id: string; workspaceId: string };
  db: Database;
  /**
   * GitHub App settings and the secret that signs install links. Missing
   * when the server has no GitHub App set up.
   */
  github?: GitHubConfig & { stateSecret: string };
  /** Tells open tabs in a workspace that something changed. */
  publish: Publish;
  /** Where the request came from, for the audit log. */
  request?: { ip?: string | null; userAgent?: string | null };
  session: Session | null;
  /**
   * Where attachments are stored, and the size limits. Missing when the
   * server has no storage set up, which turns attachments off.
   */
  storage?: StorageSettings;
  /**
   * Whether webhooks may point at private and local addresses. Off unless
   * the server sets WEBHOOK_ALLOW_PRIVATE_URLS.
   */
  webhooksAllowPrivateUrls?: boolean;
}
