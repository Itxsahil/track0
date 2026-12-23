import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { call, ORPCError } from "@orpc/server";

import { appRouter } from "../src/routers/index";
import {
  attachmentDownloadUrl,
  linkedAttachmentIds,
  safeFilename,
} from "../src/services/attachments";
import { createIssue } from "../src/services/issues";
import { createTeam } from "../src/services/teams";
import type { AttachmentStorage, StorageSettings } from "../src/storage";
import {
  addMember,
  contextFor,
  createUser,
  createWorkspace,
  db,
  migrateFresh,
  truncateAll,
} from "./helpers";

beforeAll(migrateFresh);
beforeEach(truncateAll);

const MB = 1024 * 1024;

/** Storage in memory: tests "upload" by putting a file into `files`. */
function memoryStorage() {
  const files = new Map<string, { size: number; type: string }>();
  const deleted: string[] = [];
  const store: AttachmentStorage = {
    uploadUrl: (key, { contentType }) =>
      `https://bucket.test/${key}?put&type=${contentType}`,
    downloadUrl: (key) => `https://bucket.test/${key}?get`,
    stat: (key) => Promise.resolve(files.get(key) ?? null),
    delete: (key) => {
      files.delete(key);
      deleted.push(key);
      return Promise.resolve();
    },
  };
  const settings: StorageSettings = {
    store,
    maxImageBytes: 5 * MB,
    maxVideoBytes: 50 * MB,
  };
  return { files, deleted, settings };
}

async function codeOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  );
  return error instanceof ORPCError ? error.code : "OK";
}

/** ENG is public, SEC is private; the guest is only in ENG. */
async function setup() {
  const storage = memoryStorage();
  const owner = await createUser("Owner");
  const workspace = await createWorkspace(owner.id);
  const member = await createUser("Member");
  await addMember(workspace.id, member.id);
  const guest = await createUser("Guest");
  await addMember(workspace.id, guest.id, "guest");
  const outsider = await createUser("Outsider");
  const as = (who: typeof owner) => ({
    context: { ...contextFor(who), storage: storage.settings },
  });
  const W = { workspaceId: workspace.id };
  const eng = await createTeam(db, { ...W, key: "ENG", name: "Engineering" });
  const sec = await createTeam(db, {
    ...W,
    key: "SEC",
    name: "Security",
    private: true,
    creatorId: owner.id,
  });
  await call(
    appRouter.teams.addMember,
    { ...W, teamId: eng.id, userId: guest.id },
    as(owner)
  );
  return { storage, owner, member, guest, outsider, as, W, eng, sec };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Uploads a file the way the browser does: start, PUT, complete. */
async function upload(
  s: Setup,
  who: Setup["owner"],
  file = { filename: "shot.png", contentType: "image/png", size: 1000 }
) {
  const started = await call(
    appRouter.attachments.createUpload,
    { ...s.W, ...file },
    s.as(who)
  );
  const key = `${s.W.workspaceId}/${started.id}/${started.filename}`;
  s.storage.files.set(key, { size: file.size, type: file.contentType });
  await call(
    appRouter.attachments.complete,
    { ...s.W, attachmentId: started.id },
    s.as(who)
  );
  return { ...started, key };
}

const downloadFor = (s: Setup, who: Setup["owner"], attachmentId: string) =>
  attachmentDownloadUrl(db, s.storage.settings, {
    attachmentId,
    userId: who.id,
  });

describe("attachments", () => {
  test("uploads an image and links it from a description", async () => {
    const s = await setup();
    const file = await upload(s, s.member);
    expect(file.uploadUrl).toContain("?put&type=image/png");
    expect(file.path).toBe(`/api/attachments/${file.id}/shot.png`);

    // Before it's linked, only the uploader can see it.
    expect(await downloadFor(s, s.member, file.id)).toContain(file.key);
    expect(await downloadFor(s, s.owner, file.id)).toBeNull();

    const issue = await call(
      appRouter.issues.create,
      {
        ...s.W,
        teamId: s.eng.id,
        title: "Broken layout",
        description: `See ![shot.png](${file.path})`,
      },
      s.as(s.member)
    );
    expect(await downloadFor(s, s.owner, file.id)).toContain(file.key);
    expect(await downloadFor(s, s.guest, file.id)).toContain(file.key);
    expect(await downloadFor(s, s.outsider, file.id)).toBeNull();
    expect(issue.description).toContain(file.path);
  });

  test("files on a private team's issue stay private", async () => {
    const s = await setup();
    const file = await upload(s, s.owner);
    const secret = await createIssue(db, {
      ...s.W,
      teamId: s.sec.id,
      actorId: s.owner.id,
      title: "Leaked key",
    });
    await call(
      appRouter.comments.create,
      { ...s.W, issueId: secret.id, body: `![](${file.path})` },
      s.as(s.owner)
    );
    expect(await downloadFor(s, s.owner, file.id)).toContain(file.key);
    expect(await downloadFor(s, s.member, file.id)).toBeNull();
    expect(await downloadFor(s, s.guest, file.id)).toBeNull();
  });

  test("someone else's unlinked upload can't be claimed", async () => {
    const s = await setup();
    const mine = await upload(s, s.owner);
    await call(
      appRouter.issues.create,
      {
        ...s.W,
        teamId: s.eng.id,
        title: "Trying to borrow a file",
        description: `![](${mine.path})`,
      },
      s.as(s.member)
    );
    expect(await downloadFor(s, s.member, mine.id)).toBeNull();
  });

  test("refuses types and sizes the server doesn't allow", async () => {
    const s = await setup();
    const start = (filename: string, contentType: string, size: number) =>
      codeOf(
        call(
          appRouter.attachments.createUpload,
          { ...s.W, filename, contentType, size },
          s.as(s.member)
        )
      );
    expect(await start("logo.svg", "image/svg+xml", 100)).toBe("BAD_REQUEST");
    expect(await start("page.html", "text/html", 100)).toBe("BAD_REQUEST");
    expect(await start("big.png", "image/png", 6 * MB)).toBe("BAD_REQUEST");
    expect(await start("clip.mp4", "video/mp4", 40 * MB)).toBe("OK");
    expect(await start("long.mp4", "video/mp4", 60 * MB)).toBe("BAD_REQUEST");
  });

  test("checks the stored file, since a signed URL can't limit size", async () => {
    const s = await setup();
    const started = await call(
      appRouter.attachments.createUpload,
      { ...s.W, filename: "small.png", contentType: "image/png", size: 1000 },
      s.as(s.member)
    );
    const key = `${s.W.workspaceId}/${started.id}/small.png`;
    const complete = () =>
      codeOf(
        call(
          appRouter.attachments.complete,
          { ...s.W, attachmentId: started.id },
          s.as(s.member)
        )
      );
    // Nothing uploaded yet.
    expect(await complete()).toBe("BAD_REQUEST");
    // Far bigger than announced: deleted, and the attachment is gone.
    s.storage.files.set(key, { size: 9 * MB, type: "image/png" });
    expect(await complete()).toBe("BAD_REQUEST");
    expect(s.storage.deleted).toContain(key);
    expect(await complete()).toBe("NOT_FOUND");
  });

  test("only the uploader can complete an upload", async () => {
    const s = await setup();
    const started = await call(
      appRouter.attachments.createUpload,
      { ...s.W, filename: "a.png", contentType: "image/png", size: 10 },
      s.as(s.member)
    );
    expect(
      await codeOf(
        call(
          appRouter.attachments.complete,
          { ...s.W, attachmentId: started.id },
          s.as(s.owner)
        )
      )
    ).toBe("NOT_FOUND");
  });

  test("is off when the server has no storage", async () => {
    const s = await setup();
    const context = { context: contextFor(s.member) };
    expect(
      await call(appRouter.attachments.limits, undefined, context)
    ).toEqual({ enabled: false, maxImageBytes: 0, maxVideoBytes: 0 });
    expect(
      await codeOf(
        call(
          appRouter.attachments.createUpload,
          { ...s.W, filename: "a.png", contentType: "image/png", size: 10 },
          context
        )
      )
    ).toBe("PRECONDITION_FAILED");
  });

  test("finds attachment links and cleans filenames", () => {
    const id = "0b6f8f9e-6a0e-4d6a-9d3c-5f1f2b3c4d5e";
    expect(
      linkedAttachmentIds(
        `![a](/api/attachments/${id}/a.png) and ![b](https://t0.dev/api/attachments/${id.toUpperCase()}/b.mp4)`
      )
    ).toEqual([id]);
    expect(safeFilename("Screen Shot 2026-12-23 at 9.41.png")).toBe(
      "Screen-Shot-2026-12-23-at-9.41.png"
    );
    expect(safeFilename('../"evil".png')).toBe("evil-.png");
    expect(safeFilename("...")).toBe("file");
  });
});
