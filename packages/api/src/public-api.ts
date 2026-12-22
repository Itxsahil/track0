import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { OpenAPIReferencePlugin } from "@orpc/openapi/plugins";
import { ORPCError, onError } from "@orpc/server";
import { ZodToJsonSchemaConverter } from "@orpc/zod/zod4";

import type { Context } from "./context";
import { restRouter } from "./rest";
import { appRouter } from "./routers/index";
import { apiKeyFromHeaders, authenticateApiKey } from "./services/api-keys";

/** Where the public API lives; its docs are served at this path too. */
export const PUBLIC_API_PREFIX = "/api/v1";

/** Every procedure, plus the friendlier REST routes (see rest.ts). */
const publicRouter = { ...appRouter, rest: restRouter };

/**
 * The public REST API: every procedure, as POST /api/v1/<router>/<name>
 * with a JSON body, the friendlier routes in rest.ts (GET /issues/ENG-12
 * and so on), an OpenAPI spec at /api/v1/spec.json and docs at /api/v1.
 */
export function createPublicApiHandler() {
  return new OpenAPIHandler(publicRouter, {
    plugins: [
      new OpenAPIReferencePlugin({
        docsTitle: "track0 API",
        schemaConverters: [new ZodToJsonSchemaConverter()],
        specGenerateOptions: {
          info: {
            title: "track0 API",
            version: "1",
            description:
              "Send an API key from Settings → API keys as `Authorization: Bearer t0_…`. A key works in the workspace it was created in and acts as the person who created it.",
          },
          servers: [{ url: PUBLIC_API_PREFIX }],
          components: {
            securitySchemes: {
              apiKey: { type: "http", scheme: "bearer" },
            },
          },
          security: [{ apiKey: [] }],
        },
      }),
    ],
    interceptors: [
      onError((error) => {
        // Expected errors (bad input, not found) are the caller's to see;
        // log only the unexpected ones.
        if (!(error instanceof ORPCError) || error.status >= 500) {
          console.error(error);
        }
      }),
    ],
  });
}

/**
 * The context for a public API request. Only an API key signs it in:
 * browser cookies are ignored, so another site can't use someone's
 * session against this API.
 */
export async function publicApiContext(
  base: Omit<Context, "session" | "apiKey">,
  headers: Headers
): Promise<Context> {
  const key = apiKeyFromHeaders(headers);
  const identity = key ? await authenticateApiKey(base.db, key) : null;
  if (!identity) {
    return { ...base, session: null };
  }
  return { ...base, session: identity.session, apiKey: identity.apiKey };
}
