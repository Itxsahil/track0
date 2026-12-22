import { ORPCError } from "@orpc/server";

import type { CompileContext, CompiledQuery } from "./compile";
import { compileQuery } from "./compile";
import { TqlError } from "./errors";
import { parseQuery } from "./parse";

export type { CompiledQuery, QueryVocabulary } from "./compile";
export { loadQueryVocabulary } from "./compile";
export { MAX_QUERY_LENGTH } from "./parse";

/**
 * Parses and compiles a TQL query. A mistake becomes BAD_REQUEST, with
 * where it is in data ({ start, end }) so the UI can point at it.
 */
export async function compileTql(
  text: string,
  context: CompileContext
): Promise<CompiledQuery | undefined> {
  try {
    const node = parseQuery(text);
    return node ? await compileQuery(node, context) : undefined;
  } catch (error) {
    if (error instanceof TqlError) {
      throw new ORPCError("BAD_REQUEST", {
        message: error.message,
        data: { start: error.start, end: error.end },
        cause: error,
      });
    }
    throw error;
  }
}
