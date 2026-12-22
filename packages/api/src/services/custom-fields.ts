import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import type { CustomFieldOption } from "@track0/db/schema/tracker";
import {
  customField,
  issue,
  issueEvent,
  issueFieldValue,
  team,
} from "@track0/db/schema/tracker";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";

import { badRequest, isUniqueViolation, notFound } from "./errors";
import type { Executor, WorkspaceRole } from "./workspaces";

export const FIELD_TYPES = [
  "text",
  "number",
  "select",
  "date",
  "checkbox",
  "url",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export type FieldValue = string | number | boolean;
type FieldRow = typeof customField.$inferSelect;

const MAX_TEXT = 2000;
const COLOR = /^#[0-9a-f]{6}$/iu;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export function assertCanManageFields(role: WorkspaceRole) {
  if (role !== "owner" && role !== "admin") {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can manage custom fields",
    });
  }
}

// --- Values ----------------------------------------------------------------

function isValidDay(value: string) {
  if (!DAY.test(value)) {
    return false;
  }
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function selectValue(field: FieldRow, raw: unknown): string {
  const text = String(raw).trim();
  const option =
    field.options.find((entry) => entry.id === text) ??
    field.options.find(
      (entry) => entry.name.toLowerCase() === text.toLowerCase()
    );
  if (!option) {
    throw badRequest(
      `"${text}" isn't an option of ${field.name}. Options: ${field.options.map((entry) => entry.name).join(", ")}`
    );
  }
  return option.id;
}

function numberValue(field: FieldRow, raw: unknown): number {
  const value = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(value)) {
    throw badRequest(`${field.name} takes a number`);
  }
  return value;
}

function checkboxValue(field: FieldRow, raw: unknown): boolean {
  if (typeof raw === "boolean") {
    return raw;
  }
  const text = String(raw).trim().toLowerCase();
  if (text === "true" || text === "false") {
    return text === "true";
  }
  throw badRequest(`${field.name} takes true or false`);
}

function urlValue(field: FieldRow, raw: unknown): string {
  const text = String(raw).trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch (error) {
    throw new ORPCError("BAD_REQUEST", {
      message: `${field.name} takes a full URL, such as https://example.com`,
      cause: error,
    });
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw badRequest(`${field.name} takes an http or https URL`);
  }
  return url.toString();
}

/**
 * Checks a value against the field's type and returns it as stored, or
 * null for "no value". Select fields take an option's id or its name.
 */
export function normalizeFieldValue(
  field: FieldRow,
  raw: unknown
): FieldValue | null {
  if (raw === null || raw === undefined || raw === "") {
    return null;
  }
  switch (field.type) {
    case "number":
      return numberValue(field, raw);
    case "checkbox":
      return checkboxValue(field, raw);
    case "select":
      return selectValue(field, raw);
    case "url":
      return urlValue(field, raw);
    case "date": {
      const text = String(raw).trim();
      if (!isValidDay(text)) {
        throw badRequest(`${field.name} takes a date as YYYY-MM-DD`);
      }
      return text;
    }
    default: {
      const text = String(raw).trim();
      if (text.length > MAX_TEXT) {
        throw badRequest(`${field.name} takes at most ${MAX_TEXT} characters`);
      }
      return text || null;
    }
  }
}

/** How a value reads to a person: an option's name, "Yes", a number. */
export function displayFieldValue(
  field: Pick<FieldRow, "options" | "type">,
  value: FieldValue | null
): string | null {
  if (value === null) {
    return null;
  }
  if (field.type === "select") {
    return (
      field.options.find((option) => option.id === value)?.name ??
      "a removed option"
    );
  }
  if (field.type === "checkbox") {
    return value ? "Yes" : "No";
  }
  return String(value);
}

// --- Fields ----------------------------------------------------------------

const listedFields = {
  id: customField.id,
  teamId: customField.teamId,
  name: customField.name,
  type: customField.type,
  options: customField.options,
  position: customField.position,
};

/**
 * Fields in the workspace. With a team, only the ones that apply to its
 * issues: workspace-wide fields and the team's own.
 */
export function listFields(
  db: Executor,
  input: { teamId?: string; workspaceId: string }
) {
  const filters = [eq(customField.workspaceId, input.workspaceId)];
  if (input.teamId) {
    const scope = or(
      isNull(customField.teamId),
      eq(customField.teamId, input.teamId)
    );
    if (scope) {
      filters.push(scope);
    }
  }
  return db
    .select(listedFields)
    .from(customField)
    .where(and(...filters))
    .orderBy(asc(customField.position), asc(customField.createdAt));
}

async function findField(db: Executor, workspaceId: string, fieldId: string) {
  const [row] = await db
    .select()
    .from(customField)
    .where(
      and(eq(customField.id, fieldId), eq(customField.workspaceId, workspaceId))
    )
    .limit(1);
  if (!row) {
    throw notFound("Field");
  }
  return row;
}

interface OptionInput {
  color: string;
  id?: string;
  name: string;
}

/** Validates options, keeping known ids and giving new ones an id. */
function buildOptions(
  input: OptionInput[],
  existing: CustomFieldOption[] = []
): CustomFieldOption[] {
  const known = new Set(existing.map((option) => option.id));
  const names = new Set<string>();
  return input.map((option) => {
    const name = option.name.trim();
    if (!name) {
      throw badRequest("Options need a name");
    }
    if (names.has(name.toLowerCase())) {
      throw badRequest(`"${name}" is listed twice`);
    }
    names.add(name.toLowerCase());
    if (!COLOR.test(option.color)) {
      throw badRequest("Option colors look like #ef4444");
    }
    const id = option.id && known.has(option.id) ? option.id : randomUUID();
    return { id, name, color: option.color.toLowerCase() };
  });
}

function nameConflict(error: unknown, name: string): never {
  if (isUniqueViolation(error)) {
    throw badRequest(`There's already a field called "${name}" there`);
  }
  throw error;
}

export interface CreateFieldInput {
  name: string;
  options?: OptionInput[];
  teamId?: string | null;
  type: FieldType;
  workspaceId: string;
}

export async function createField(db: Database, input: CreateFieldInput) {
  if (input.teamId) {
    const [found] = await db
      .select({ id: team.id })
      .from(team)
      .where(
        and(eq(team.id, input.teamId), eq(team.workspaceId, input.workspaceId))
      )
      .limit(1);
    if (!found) {
      throw notFound("Team");
    }
  }
  if (input.type === "select" && !input.options?.length) {
    throw badRequest("A select field needs at least one option");
  }
  const options =
    input.type === "select" ? buildOptions(input.options ?? []) : [];
  try {
    const [created] = await db
      .insert(customField)
      .values({
        workspaceId: input.workspaceId,
        teamId: input.teamId ?? null,
        name: input.name,
        type: input.type,
        options,
        position: sql`(select coalesce(max(${customField.position}) + 1, 0) from ${customField} where ${customField.workspaceId} = ${input.workspaceId})`,
      })
      .returning(listedFields);
    return created;
  } catch (error) {
    return nameConflict(error, input.name);
  }
}

/**
 * Renames a field or changes a select field's options. Its type stays the
 * same. Removing an option clears it from the issues that had it.
 */
export function updateField(
  db: Database,
  input: {
    fieldId: string;
    name?: string;
    options?: OptionInput[];
    workspaceId: string;
  }
) {
  return db
    .transaction(async (tx) => {
      const current = await findField(tx, input.workspaceId, input.fieldId);
      let options: CustomFieldOption[] | undefined;
      if (input.options !== undefined) {
        if (current.type !== "select") {
          throw badRequest("Only select fields have options");
        }
        if (input.options.length === 0) {
          throw badRequest("A select field needs at least one option");
        }
        options = buildOptions(input.options, current.options);
        const kept = new Set(options.map((option) => option.id));
        const removed = current.options
          .map((option) => option.id)
          .filter((id) => !kept.has(id));
        if (removed.length > 0) {
          await tx
            .delete(issueFieldValue)
            .where(
              and(
                eq(issueFieldValue.fieldId, current.id),
                inArray(sql<string>`${issueFieldValue.value} #>> '{}'`, removed)
              )
            );
        }
      }
      const [updated] = await tx
        .update(customField)
        .set({ name: input.name, options })
        .where(eq(customField.id, current.id))
        .returning(listedFields);
      return updated;
    })
    .catch((error: unknown) => nameConflict(error, input.name ?? ""));
}

/** Deletes a field and every issue's value for it. */
export async function deleteField(
  db: Database,
  input: { fieldId: string; workspaceId: string }
) {
  const current = await findField(db, input.workspaceId, input.fieldId);
  await db.delete(customField).where(eq(customField.id, input.fieldId));
  return { id: input.fieldId, teamId: current.teamId, name: current.name };
}

// --- Issue values ----------------------------------------------------------

/** An issue's values, as { fieldId, value }. */
export function listIssueFieldValues(
  db: Executor,
  input: { issueId: string; workspaceId: string }
) {
  return db
    .select({ fieldId: issueFieldValue.fieldId, value: issueFieldValue.value })
    .from(issueFieldValue)
    .where(
      and(
        eq(issueFieldValue.issueId, input.issueId),
        eq(issueFieldValue.workspaceId, input.workspaceId)
      )
    );
}

export interface SetFieldValueInput {
  actorId: string;
  fieldId: string;
  issueId: string;
  /** null clears the value. */
  value: unknown;
  workspaceId: string;
}

/**
 * Sets or clears an issue's value for a field and records the change in
 * the issue's history. Returns changed: false when nothing changed.
 */
export function setIssueFieldValue(db: Database, input: SetFieldValueInput) {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: issue.id, teamId: issue.teamId })
      .from(issue)
      .where(
        and(
          eq(issue.id, input.issueId),
          eq(issue.workspaceId, input.workspaceId)
        )
      )
      .for("update");
    if (!target) {
      throw notFound("Issue");
    }
    const field = await findField(tx, input.workspaceId, input.fieldId);
    if (field.teamId && field.teamId !== target.teamId) {
      throw badRequest(`${field.name} doesn't apply to this issue's team`);
    }
    const value = normalizeFieldValue(field, input.value);
    const [existing] = await tx
      .select({ value: issueFieldValue.value })
      .from(issueFieldValue)
      .where(
        and(
          eq(issueFieldValue.issueId, target.id),
          eq(issueFieldValue.fieldId, field.id)
        )
      )
      .limit(1);
    const previous = existing?.value ?? null;
    if (previous === value) {
      return { fieldId: field.id, value, changed: false };
    }
    if (value === null) {
      await tx
        .delete(issueFieldValue)
        .where(
          and(
            eq(issueFieldValue.issueId, target.id),
            eq(issueFieldValue.fieldId, field.id)
          )
        );
    } else {
      await tx
        .insert(issueFieldValue)
        .values({
          issueId: target.id,
          fieldId: field.id,
          workspaceId: input.workspaceId,
          value,
        })
        .onConflictDoUpdate({
          target: [issueFieldValue.issueId, issueFieldValue.fieldId],
          set: { value },
        });
    }
    await tx
      .update(issue)
      .set({ updatedAt: new Date() })
      .where(eq(issue.id, target.id));
    await tx.insert(issueEvent).values({
      workspaceId: input.workspaceId,
      issueId: target.id,
      actorId: input.actorId,
      type: "field_changed",
      // Names too, so the history still reads well if the field or an
      // option is renamed or removed later.
      data: {
        fieldId: field.id,
        fieldName: field.name,
        from: previous,
        to: value,
        fromLabel: displayFieldValue(field, previous),
        toLabel: displayFieldValue(field, value),
      },
    });
    return { fieldId: field.id, value, changed: true };
  });
}
