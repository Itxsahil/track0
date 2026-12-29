import type { Schema } from "./schema";

/**
 * Who a query or mutator runs for. The API sets it from the verified sync
 * token; the browser sets the same value, so its own copy of a query
 * matches what the server sends.
 */
export interface ZeroContext {
  /**
   * Workspaces whose allowed sign-in methods (Settings → Security) don't
   * include this sign-in. Their queries return nothing. Set by the API;
   * the browser leaves it out.
   */
  blockedWorkspaceIds?: readonly string[];
  /** How the session signed in, for mutators. Set by the API. */
  signInMethod?: string | null;
  userId: string;
}

declare module "@rocicorp/zero" {
  interface DefaultTypes {
    context: ZeroContext;
    schema: Schema;
  }
}
