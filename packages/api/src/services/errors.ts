import { ORPCError } from "@orpc/server";

const UNIQUE_VIOLATION = "23505";

function pgErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return;
  }
  if ("code" in error && typeof error.code === "string") {
    return error.code;
  }
  // Drizzle wraps the driver error in DrizzleQueryError.cause.
  if ("cause" in error) {
    return pgErrorCode(error.cause);
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return pgErrorCode(error) === UNIQUE_VIOLATION;
}

export function notFound(what: string): ORPCError<"NOT_FOUND", undefined> {
  return new ORPCError("NOT_FOUND", { message: `${what} not found` });
}

export function badRequest(
  message: string
): ORPCError<"BAD_REQUEST", undefined> {
  return new ORPCError("BAD_REQUEST", { message });
}
