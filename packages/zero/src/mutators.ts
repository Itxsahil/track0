import { defineMutator, defineMutators } from "@rocicorp/zero";
import { generateKeyBetween } from "fractional-indexing";
import { z } from "zod";

import "./context";
import { zql } from "./queries";

/*
 * Issue changes. Each mutator runs twice: in the browser right away, on
 * Zero's local copy, so the list and board update before the server
 * answers; then on the server, where packages/api replaces it with the
 * same service the API uses (permissions, history, SLAs, automations).
 * The server's result is what syncs back, so the browser's version only
 * needs to be a good guess.
 */

const workspaceId = z.string().min(1);
const issueId = z.uuid();
const userId = z.string().min(1);

export const updateIssueArgs = z.object({
  workspaceId,
  issueId,
  title: z.string().trim().min(1).max(500).optional(),
  description: z.string().max(100_000).nullable().optional(),
  priority: z.int().min(0).max(4).optional(),
  stateId: z.uuid().optional(),
  assigneeId: userId.nullable().optional(),
  parentId: z.uuid().nullable().optional(),
  cycleId: z.uuid().nullable().optional(),
  projectId: z.uuid().nullable().optional(),
  milestoneId: z.uuid().nullable().optional(),
  dueDate: z.iso.date().nullable().optional(),
});

export const moveIssueArgs = z.object({
  workspaceId,
  issueId,
  stateId: z.uuid().optional(),
  previousId: z.uuid().nullable().optional(),
  nextId: z.uuid().nullable().optional(),
});

export const setIssueLabelsArgs = z.object({
  workspaceId,
  issueId,
  labelIds: z.array(z.uuid()).max(50),
});

export const setIssueArchivedArgs = z.object({
  workspaceId,
  issueId,
  archived: z.boolean(),
});

/** "2027-01-31" as Zero stores a date: midnight UTC, in milliseconds. */
function dayToMs(day: string | null) {
  return day === null ? null : Date.parse(`${day}T00:00:00Z`);
}

/** A sort key between two neighbours, as the server's moveIssue picks it. */
function keyBetween(before: string | null, after: string | null) {
  return before !== null && after !== null && before >= after
    ? generateKeyBetween(before, null)
    : generateKeyBetween(before, after);
}

export const mutators = defineMutators({
  issue: {
    update: defineMutator(updateIssueArgs, async ({ args, tx }) => {
      const { issueId: id, workspaceId: _workspace, dueDate, ...fields } = args;
      await tx.mutate.issue.update({
        id,
        ...fields,
        ...(dueDate === undefined ? {} : { dueDate: dayToMs(dueDate) }),
        // Any state change is a triage decision.
        ...(fields.stateId ? { inTriage: false, snoozedUntil: null } : {}),
        // A new project clears the milestone unless one comes with it.
        ...(fields.projectId !== undefined && fields.milestoneId === undefined
          ? { milestoneId: null }
          : {}),
      });
    }),

    move: defineMutator(moveIssueArgs, async ({ args, tx }) => {
      const sortKey = async (id: string | null | undefined) => {
        if (!id) {
          return null;
        }
        const row = await tx.run(zql.issue.where("id", id).one());
        return row?.sortOrder ?? null;
      };
      const sortOrder = keyBetween(
        await sortKey(args.previousId),
        await sortKey(args.nextId)
      );
      await tx.mutate.issue.update({
        id: args.issueId,
        sortOrder,
        ...(args.stateId
          ? { stateId: args.stateId, inTriage: false, snoozedUntil: null }
          : {}),
      });
    }),

    setLabels: defineMutator(setIssueLabelsArgs, async ({ args, tx }) => {
      const current = await tx.run(
        zql.issueLabel.where("issueId", args.issueId)
      );
      const wanted = new Set(args.labelIds);
      const had = new Set(current.map((row) => row.labelId));
      await Promise.all([
        ...current
          .filter((row) => !wanted.has(row.labelId))
          .map((row) => tx.mutate.issueLabel.delete(row)),
        ...args.labelIds
          .filter((labelId) => !had.has(labelId))
          .map((labelId) =>
            tx.mutate.issueLabel.insert({ issueId: args.issueId, labelId })
          ),
      ]);
    }),

    setArchived: defineMutator(setIssueArchivedArgs, async ({ args, tx }) => {
      await tx.mutate.issue.update({
        id: args.issueId,
        archivedAt: args.archived ? Date.now() : null,
      });
    }),
  },
});

export type Mutators = typeof mutators;
