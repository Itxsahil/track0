import type { Schema } from "./schema";

/**
 * Who a query or mutator runs for. The API sets it from the verified sync
 * token; the browser sets the same value, so its own copy of a query
 * matches what the server sends.
 */
export interface ZeroContext {
  userId: string;
}

declare module "@rocicorp/zero" {
  interface DefaultTypes {
    context: ZeroContext;
    schema: Schema;
  }
}
