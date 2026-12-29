import { ORPCError } from "@orpc/server";
import type { ReadonlyJSONValue } from "@rocicorp/zero";
import {
  defineMutators,
  defineMutatorWithType,
  mustGetMutator,
  mustGetQuery,
} from "@rocicorp/zero";
import { handleMutateRequest, handleQueryRequest } from "@rocicorp/zero/server";
import { zeroDrizzle } from "@rocicorp/zero/server/adapters/drizzle";
import {
  allowedSignInMethods,
  isSignInMethodAllowed,
  SIGN_IN_METHOD_NOT_ALLOWED,
} from "@track0/auth/sign-in-method";
import type { Database } from "@track0/db";
import { member } from "@track0/db/schema/auth";
import { workspaceSecurity } from "@track0/db/schema/tracker";
import type { Schema, ZeroContext } from "@track0/zero";
import {
  moveIssueArgs,
  mutators,
  queries,
  schema,
  setIssueArchivedArgs,
  setIssueLabelsArgs,
  updateIssueArgs,
} from "@track0/zero";
import { and, eq } from "drizzle-orm";

import { assertIssueVisible, loadTeamAccess } from "./access";
import type { Publish, RealtimeEvent } from "./realtime";
import { linkAttachments } from "./services/attachments";
import { notFound } from "./services/errors";
import {
  moveIssue,
  setIssueArchived,
  setIssueLabels,
  updateIssue,
} from "./services/issues";
import type { Executor } from "./services/workspaces";
import { getMemberRole } from "./services/workspaces";
import type { ZeroTokenHolder } from "./zero-token";

/**
 * The endpoints zero-cache calls on the browser's behalf: /zero/query
 * turns a named query into the ZQL zero-cache runs, and /zero/mutate runs
 * a named mutator in a Postgres transaction. Both run for the user the
 * sync token names, never for anyone the request claims to be.
 */

/**
 * The workspaces this person belongs to whose allowed sign-in methods
 * (Settings → Security) leave out the way they signed in.
 */
export async function blockedWorkspaces(
  db: Executor,
  holder: ZeroTokenHolder
): Promise<string[]> {
  const rows = await db
    .select({
      id: workspaceSecurity.workspaceId,
      allowed: workspaceSecurity.allowedMethods,
    })
    .from(workspaceSecurity)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, workspaceSecurity.workspaceId),
        eq(member.userId, holder.userId)
      )
    );
  return rows
    .filter((row) => !isSignInMethodAllowed(row.allowed, holder.signInMethod))
    .map((row) => row.id);
}

export async function handleZeroQuery(
  request: Request,
  holder: ZeroTokenHolder,
  db: Executor
) {
  const { userId } = holder;
  const ctx: ZeroContext = {
    userId,
    blockedWorkspaceIds: await blockedWorkspaces(db, holder),
  };
  return handleQueryRequest({
    request,
    schema,
    userID: userId,
    handler: (name, args) => mustGetQuery(queries, name).fn({ args, ctx }),
  });
}

type DrizzleTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

const defineServerMutator = defineMutatorWithType<
  Schema,
  ZeroContext,
  DrizzleTransaction
>();

export interface Change {
  event: RealtimeEvent;
  workspaceId: string;
}

/** The transaction Zero opened for this mutation, as a Drizzle one. */
function drizzleOf(tx: {
  location: "client" | "server";
  dbTransaction?: { wrappedTransaction: DrizzleTransaction };
}) {
  if (tx.location !== "server" || !tx.dbTransaction) {
    throw new Error("Server mutators only run on the server");
  }
  return tx.dbTransaction.wrappedTransaction;
}

/**
 * Checks the user may see the issue (and so change it), with the same
 * rules as the API's requireWorkspaceMember and assertIssueVisible.
 */
async function assertCanChange(
  db: DrizzleTransaction,
  ctx: ZeroContext,
  workspaceId: string,
  issueIds: (string | null | undefined)[]
) {
  const { userId } = ctx;
  const role = await getMemberRole(db, workspaceId, userId);
  if (!role) {
    throw notFound("Workspace");
  }
  const allowed = await allowedSignInMethods(db, workspaceId);
  if (!isSignInMethodAllowed(allowed, ctx.signInMethod)) {
    throw new ORPCError("FORBIDDEN", {
      message: "This workspace asks you to sign in another way",
      data: { reason: SIGN_IN_METHOD_NOT_ALLOWED, allowed },
    });
  }
  const access = await loadTeamAccess(db, workspaceId, userId, role);
  await Promise.all(
    issueIds
      .filter((id): id is string => Boolean(id))
      .map((id) => assertIssueVisible(db, access, workspaceId, id))
  );
}

/**
 * The server side of each issue mutator: the same services the API runs,
 * inside the transaction Zero commits along with the mutation's id. The
 * realtime events for other pages are collected, to be sent once the
 * transaction has committed.
 */
function serverMutators(changes: Change[]) {
  const record = (workspaceId: string, id: string, actorId: string) => {
    changes.push({
      workspaceId,
      event: { entity: "issue", action: "updated", id, actorId },
    });
  };
  return defineMutators(mutators, {
    issue: {
      update: defineServerMutator(
        updateIssueArgs,
        async ({ args, ctx, tx }) => {
          const db = drizzleOf(tx);
          await assertCanChange(db, ctx, args.workspaceId, [
            args.issueId,
            args.parentId,
          ]);
          const updated = await updateIssue(db, {
            ...args,
            actorId: ctx.userId,
          });
          await linkAttachments(db, {
            actorId: ctx.userId,
            issueId: updated.id,
            markdown: args.description,
            workspaceId: args.workspaceId,
          });
          record(args.workspaceId, updated.id, ctx.userId);
        }
      ),
      move: defineServerMutator(moveIssueArgs, async ({ args, ctx, tx }) => {
        const db = drizzleOf(tx);
        await assertCanChange(db, ctx, args.workspaceId, [args.issueId]);
        const moved = await moveIssue(db, { ...args, actorId: ctx.userId });
        record(args.workspaceId, moved.id, ctx.userId);
      }),
      setLabels: defineServerMutator(
        setIssueLabelsArgs,
        async ({ args, ctx, tx }) => {
          const db = drizzleOf(tx);
          await assertCanChange(db, ctx, args.workspaceId, [args.issueId]);
          const result = await setIssueLabels(db, {
            ...args,
            actorId: ctx.userId,
          });
          record(args.workspaceId, result.id, ctx.userId);
        }
      ),
      setArchived: defineServerMutator(
        setIssueArchivedArgs,
        async ({ args, ctx, tx }) => {
          const db = drizzleOf(tx);
          await assertCanChange(db, ctx, args.workspaceId, [args.issueId]);
          const result = await setIssueArchived(db, {
            ...args,
            actorId: ctx.userId,
          });
          record(args.workspaceId, result.id, ctx.userId);
        }
      ),
    },
  });
}

export function createZeroDbProvider(db: Database) {
  return zeroDrizzle(schema, db);
}

export type ZeroDbProvider = ReturnType<typeof createZeroDbProvider>;

type ZeroTransaction = Parameters<
  Parameters<ZeroDbProvider["transaction"]>[0]
>[0];

/** Runs one named mutator's server side in Zero's transaction. */
export function runServerMutator(
  tx: ZeroTransaction,
  name: string,
  args: ReadonlyJSONValue | undefined,
  ctx: ZeroContext,
  changes: Change[]
): Promise<ReadonlyJSONValue | undefined> {
  return mustGetMutator(serverMutators(changes), name)
    .fn({ args, ctx, tx })
    .then((result) => result ?? undefined);
}

export async function handleZeroMutate(
  request: Request,
  holder: ZeroTokenHolder,
  dbProvider: ZeroDbProvider,
  publish: Publish
) {
  const { userId } = holder;
  const ctx: ZeroContext = { userId, signInMethod: holder.signInMethod };
  const changes: Change[] = [];
  const response = await handleMutateRequest({
    request,
    dbProvider,
    userID: userId,
    handler: (transact) =>
      transact((tx, name, args) =>
        runServerMutator(tx, name, args, ctx, changes)
      ),
  });
  // Open tabs on pages that still read from the API refetch.
  for (const change of changes) {
    publish(change.workspaceId, change.event);
  }
  return response;
}
