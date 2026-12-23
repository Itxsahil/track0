import { ORPCError } from "@orpc/server";
import { attachment, comment, issue } from "@track0/db/schema/tracker";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";

import { canSeeTeam, loadTeamAccess } from "../access";
import type { StorageSettings } from "../storage";
import type { Executor } from "./workspaces";
import { getMemberRole } from "./workspaces";

/** Types shown inline; anything else (SVG can carry scripts) is refused. */
const IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
]);
const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);

export type AttachmentKind = "image" | "video";

export function attachmentKind(contentType: string): AttachmentKind | null {
  if (IMAGE_TYPES.has(contentType)) {
    return "image";
  }
  return VIDEO_TYPES.has(contentType) ? "video" : null;
}

/** How long signed upload and download URLs work. */
const UPLOAD_URL_SECONDS = 10 * 60;
const DOWNLOAD_URL_SECONDS = 60 * 60;

/** The link descriptions and comments use; track0 checks access behind it. */
export function attachmentPath(id: string, filename: string): string {
  return `/api/attachments/${id}/${filename}`;
}

const UNSAFE_FILENAME_CHARACTERS = /[^\w.-]+/gu;
const EDGE_DOTS_AND_DASHES = /^[.-]+|[.-]+$/gu;

/** A filename safe in URLs, storage keys and download headers. */
export function safeFilename(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(UNSAFE_FILENAME_CHARACTERS, "-")
    .replace(EDGE_DOTS_AND_DASHES, "")
    .slice(-100);
  return cleaned || "file";
}

function requireStorage(storage: StorageSettings | undefined) {
  if (!storage) {
    throw new ORPCError("PRECONDITION_FAILED", {
      message: "Attachments aren't set up on this server.",
    });
  }
  return storage;
}

function megabytes(bytes: number) {
  return `${Math.round(bytes / 1024 / 1024)} MB`;
}

/** Checks the type and size against what the server allows. */
function checkFile(
  storage: StorageSettings,
  contentType: string,
  size: number
) {
  const kind = attachmentKind(contentType);
  if (!kind) {
    throw new ORPCError("BAD_REQUEST", {
      message:
        "Only images (PNG, JPEG, GIF, WebP, AVIF) and videos (MP4, WebM, MOV) can be attached.",
    });
  }
  const limit =
    kind === "image" ? storage.maxImageBytes : storage.maxVideoBytes;
  if (size > limit) {
    throw new ORPCError("BAD_REQUEST", {
      message: `That ${kind} is ${megabytes(size)}; the limit is ${megabytes(limit)}.`,
    });
  }
  return kind;
}

export interface CreateUploadInput {
  contentType: string;
  filename: string;
  size: number;
  uploaderId: string;
  workspaceId: string;
}

/**
 * Starts an upload: records a pending attachment and returns a signed URL
 * the browser PUTs the file to (with the same Content-Type).
 */
export async function createUpload(
  db: Executor,
  storageSettings: StorageSettings | undefined,
  input: CreateUploadInput
) {
  const storage = requireStorage(storageSettings);
  const kind = checkFile(storage, input.contentType, input.size);
  const filename = safeFilename(input.filename);
  const id = crypto.randomUUID();
  const storageKey = `${input.workspaceId}/${id}/${filename}`;
  await db.insert(attachment).values({
    id,
    workspaceId: input.workspaceId,
    uploaderId: input.uploaderId,
    storageKey,
    filename,
    contentType: input.contentType,
    size: input.size,
  });
  return {
    id,
    kind,
    filename,
    path: attachmentPath(id, filename),
    uploadUrl: storage.store.uploadUrl(storageKey, {
      contentType: input.contentType,
      expiresIn: UPLOAD_URL_SECONDS,
    }),
  };
}

/**
 * Finishes an upload: checks what actually arrived in storage (the signed
 * URL can't limit size) and marks the attachment ready, or deletes it.
 */
export async function completeUpload(
  db: Executor,
  storageSettings: StorageSettings | undefined,
  input: { attachmentId: string; uploaderId: string; workspaceId: string }
) {
  const storage = requireStorage(storageSettings);
  const [row] = await db
    .select()
    .from(attachment)
    .where(
      and(
        eq(attachment.id, input.attachmentId),
        eq(attachment.workspaceId, input.workspaceId),
        eq(attachment.uploaderId, input.uploaderId)
      )
    )
    .limit(1);
  if (!row) {
    throw new ORPCError("NOT_FOUND", { message: "Upload not found" });
  }
  if (row.status === "ready") {
    return row;
  }
  const stored = await storage.store.stat(row.storageKey);
  if (!stored) {
    throw new ORPCError("BAD_REQUEST", {
      message: "The file didn't arrive. Try uploading it again.",
    });
  }
  try {
    if (stored.type.split(";")[0] !== row.contentType) {
      throw new ORPCError("BAD_REQUEST", {
        message: "The uploaded file's type doesn't match.",
      });
    }
    checkFile(storage, row.contentType, stored.size);
  } catch (error) {
    await storage.store.delete(row.storageKey);
    await db.delete(attachment).where(eq(attachment.id, row.id));
    throw error;
  }
  const [ready] = await db
    .update(attachment)
    .set({ status: "ready", size: stored.size })
    .where(eq(attachment.id, row.id))
    .returning();
  return ready ?? row;
}

const ATTACHMENT_LINK =
  /\/api\/attachments\/[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\//giu;
const ID_LENGTH = 36;
const LINK_PREFIX_LENGTH = "/api/attachments/".length;

/** The attachment ids a description or comment links to. */
export function linkedAttachmentIds(markdown: string): string[] {
  const ids = new Set<string>();
  for (const match of markdown.matchAll(ATTACHMENT_LINK)) {
    ids.add(
      match[0]
        .slice(LINK_PREFIX_LENGTH, LINK_PREFIX_LENGTH + ID_LENGTH)
        .toLowerCase()
    );
  }
  return [...ids];
}

/**
 * Ties the uploader's not-yet-linked attachments that a saved description
 * or comment links to, to its issue, so everyone who can see the issue
 * can see them. Someone else's unlinked uploads are left alone.
 */
export async function linkAttachments(
  db: Executor,
  input: {
    actorId: string;
    issueId: string;
    markdown: string | null | undefined;
    workspaceId: string;
  }
) {
  const ids = linkedAttachmentIds(input.markdown ?? "");
  if (ids.length === 0) {
    return;
  }
  await db
    .update(attachment)
    .set({ issueId: input.issueId })
    .where(
      and(
        inArray(attachment.id, ids),
        eq(attachment.workspaceId, input.workspaceId),
        eq(attachment.uploaderId, input.actorId),
        eq(attachment.status, "ready"),
        isNull(attachment.issueId)
      )
    );
}

/**
 * A short-lived storage URL for an attachment, if this person may see it:
 * a member of its workspace who can see its issue's team, or, before it's
 * linked to an issue, its uploader. Anything else reads as not found.
 */
export async function attachmentDownloadUrl(
  db: Executor,
  storageSettings: StorageSettings | undefined,
  input: {
    attachmentId: string;
    /** Set for API keys, which only work in their own workspace. */
    keyWorkspaceId?: string;
    userId: string;
  }
): Promise<string | null> {
  if (!storageSettings) {
    return null;
  }
  const [row] = await db
    .select({ file: attachment, teamId: issue.teamId })
    .from(attachment)
    .leftJoin(issue, eq(issue.id, attachment.issueId))
    .where(
      and(eq(attachment.id, input.attachmentId), eq(attachment.status, "ready"))
    )
    .limit(1);
  if (!row) {
    return null;
  }
  const { file, teamId } = row;
  if (input.keyWorkspaceId && input.keyWorkspaceId !== file.workspaceId) {
    return null;
  }
  const role = await getMemberRole(db, file.workspaceId, input.userId);
  if (!role) {
    return null;
  }
  if (teamId) {
    const access = await loadTeamAccess(
      db,
      file.workspaceId,
      input.userId,
      role
    );
    if (!canSeeTeam(access, teamId)) {
      return null;
    }
  } else if (file.uploaderId !== input.userId) {
    return null;
  }
  return storageSettings.store.downloadUrl(file.storageKey, {
    contentType: file.contentType,
    expiresIn: DOWNLOAD_URL_SECONDS,
    filename: file.filename,
  });
}

/** What the web app needs to know: whether uploads work, and the limits. */
export function attachmentLimits(storage: StorageSettings | undefined) {
  return storage
    ? {
        enabled: true,
        maxImageBytes: storage.maxImageBytes,
        maxVideoBytes: storage.maxVideoBytes,
      }
    : { enabled: false, maxImageBytes: 0, maxVideoBytes: 0 };
}

const HOUR_MS = 60 * 60 * 1000;
/** Abandoned or never-linked uploads go after a day. */
const UNLINKED_GRACE_MS = 24 * HOUR_MS;
/** Files no description or comment links to go after a week (time to undo). */
const UNREFERENCED_GRACE_MS = 7 * 24 * HOUR_MS;
/** A claim older than this was a cleanup run that died; take it again. */
const STUCK_CLAIM_MS = 10 * 60 * 1000;
const CLEANUP_BATCH = 100;

/**
 * Whether the attachment's issue still links to it, in its description or
 * any of its comments. strpos, not LIKE: no wildcards to escape.
 */
const referencedSql = sql`(
  exists (
    select 1 from ${issue}
    where ${issue.id} = ${attachment.issueId}
      and strpos(coalesce(${issue.description}, ''), '/api/attachments/' || ${attachment.id}::text || '/') > 0
  )
  or exists (
    select 1 from ${comment}
    where ${comment.issueId} = ${attachment.issueId}
      and strpos(${comment.body}, '/api/attachments/' || ${attachment.id}::text || '/') > 0
  )
)`;

export interface CleanupResult {
  deleted: number;
  /** Files the storage wouldn't delete; their rows stay for the next run. */
  failed: number;
}

/**
 * Removes attachments nobody can reach any more, file first, then row:
 * uploads never finished or never linked after a day, and files their
 * issue stopped linking to (an image deleted from a description, a
 * deleted comment) after a week. Rows are claimed with SKIP LOCKED, so
 * several servers can run this at once.
 */
export async function cleanUpAttachments(
  db: Executor,
  storage: StorageSettings | undefined,
  now = new Date()
): Promise<CleanupResult> {
  if (!storage) {
    return { deleted: 0, failed: 0 };
  }
  const at = now.toISOString();
  // Start the week's countdown for files their issue no longer links to,
  // and stop it for files linked again.
  await db
    .update(attachment)
    .set({ unreferencedSince: now })
    .where(
      and(
        eq(attachment.status, "ready"),
        isNotNull(attachment.issueId),
        isNull(attachment.unreferencedSince),
        sql`not ${referencedSql}`
      )
    );
  await db
    .update(attachment)
    .set({ unreferencedSince: null })
    .where(
      and(
        eq(attachment.status, "ready"),
        isNotNull(attachment.unreferencedSince),
        referencedSql
      )
    );

  const unlinkedBefore = new Date(now.getTime() - UNLINKED_GRACE_MS);
  const unreferencedBefore = new Date(now.getTime() - UNREFERENCED_GRACE_MS);
  const stuckBefore = new Date(now.getTime() - STUCK_CLAIM_MS);
  const due = db
    .select({ id: attachment.id })
    .from(attachment)
    .where(
      or(
        and(
          inArray(attachment.status, ["pending", "ready"]),
          isNull(attachment.issueId),
          lt(attachment.createdAt, unlinkedBefore)
        ),
        and(
          eq(attachment.status, "ready"),
          lt(attachment.unreferencedSince, unreferencedBefore)
        ),
        and(
          eq(attachment.status, "deleting"),
          lt(attachment.updatedAt, stuckBefore)
        )
      )
    )
    .limit(CLEANUP_BATCH)
    .for("update", { skipLocked: true });
  const claimed = await db
    .update(attachment)
    .set({ status: "deleting", updatedAt: sql`${at}::timestamptz` })
    .where(inArray(attachment.id, due))
    .returning({ id: attachment.id, storageKey: attachment.storageKey });

  const result: CleanupResult = { deleted: 0, failed: 0 };
  // One at a time, so a slow bucket isn't sent a hundred deletes at once.
  await claimed.reduce(async (previous, row) => {
    await previous;
    try {
      await storage.store.delete(row.storageKey);
    } catch (error) {
      console.error(`[attachments] couldn't delete ${row.storageKey}`, error);
      result.failed += 1;
      return;
    }
    await db.delete(attachment).where(eq(attachment.id, row.id));
    result.deleted += 1;
  }, Promise.resolve());
  return result;
}
