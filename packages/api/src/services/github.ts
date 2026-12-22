import { createHmac, timingSafeEqual } from "node:crypto";

import { ORPCError } from "@orpc/server";
import type { Database } from "@track0/db";
import { organization } from "@track0/db/schema/auth";
import {
  githubInstallation,
  issue,
  issueEvent,
  issuePullRequest,
  team,
  workflowState,
} from "@track0/db/schema/tracker";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { badRequest, notFound } from "./errors";
import { lifecycleFor, topOfColumnKey } from "./issues";
import type { Executor, WorkspaceRole } from "./workspaces";
import { getMemberRole } from "./workspaces";

export interface GitHubConfig {
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_CLIENT_SECRET?: string;
  /** The app's URL name: github.com/apps/<slug>. */
  GITHUB_APP_SLUG?: string;
  GITHUB_WEBHOOK_SECRET?: string;
}

/** True when every setting the GitHub integration needs is present. */
export function isGitHubConfigured(config: GitHubConfig): boolean {
  return Boolean(
    config.GITHUB_APP_SLUG &&
      config.GITHUB_APP_CLIENT_ID &&
      config.GITHUB_APP_CLIENT_SECRET &&
      config.GITHUB_WEBHOOK_SECRET
  );
}

function sign(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Checks GitHub's X-Hub-Signature-256 header against the raw body. */
export function verifyWebhookSignature(
  secret: string,
  rawBody: string,
  header: string | null | undefined
): boolean {
  if (!header?.startsWith("sha256=")) {
    return false;
  }
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  return safeEqual(expected, header);
}

const STATE_TTL_MS = 60 * 60 * 1000;

interface InstallState {
  exp: number;
  userId: string;
  workspaceId: string;
}

/**
 * A signed, expiring token naming who started connecting GitHub and for
 * which workspace. GitHub hands it back after the install.
 */
export function createInstallState(
  secret: string,
  input: { userId: string; workspaceId: string },
  now = new Date()
): string {
  const payload: InstallState = { ...input, exp: now.getTime() + STATE_TTL_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(secret, body)}`;
}

function isInstallState(value: unknown): value is InstallState {
  return (
    typeof value === "object" &&
    value !== null &&
    "exp" in value &&
    typeof value.exp === "number" &&
    "userId" in value &&
    typeof value.userId === "string" &&
    "workspaceId" in value &&
    typeof value.workspaceId === "string"
  );
}

export function readInstallState(
  secret: string,
  token: string,
  now = new Date()
): InstallState | null {
  const [body = "", signature = ""] = token.split(".");
  if (!(body && signature && safeEqual(sign(secret, body), signature))) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8")
    );
    if (!isInstallState(parsed) || parsed.exp < now.getTime()) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function isAdmin(role: WorkspaceRole | undefined) {
  return role === "owner" || role === "admin";
}

function assertAdmin(role: WorkspaceRole | undefined) {
  if (!isAdmin(role)) {
    throw new ORPCError("FORBIDDEN", {
      message: "Only workspace owners and admins can manage integrations",
    });
  }
}

/** The address that starts installing the app, for an admin. */
export function githubInstallUrl(
  config: GitHubConfig,
  secret: string,
  input: { role: WorkspaceRole; userId: string; workspaceId: string }
): string | null {
  if (!(isGitHubConfigured(config) && isAdmin(input.role))) {
    return null;
  }
  const url = new URL(
    `https://github.com/apps/${config.GITHUB_APP_SLUG}/installations/new`
  );
  url.searchParams.set("state", createInstallState(secret, input));
  return url.toString();
}

export function listGitHubInstallations(db: Executor, workspaceId: string) {
  return db
    .select({
      id: githubInstallation.id,
      installationId: githubInstallation.installationId,
      accountLogin: githubInstallation.accountLogin,
      createdAt: githubInstallation.createdAt,
    })
    .from(githubInstallation)
    .where(eq(githubInstallation.workspaceId, workspaceId))
    .orderBy(asc(githubInstallation.accountLogin));
}

/**
 * Forgets an installation in track0. The app stays installed on GitHub
 * until someone removes it there; its webhooks are then ignored.
 */
export async function disconnectGitHub(
  db: Database,
  input: { id: string; role: WorkspaceRole; workspaceId: string }
) {
  assertAdmin(input.role);
  const [removed] = await db
    .delete(githubInstallation)
    .where(
      and(
        eq(githubInstallation.id, input.id),
        eq(githubInstallation.workspaceId, input.workspaceId)
      )
    )
    .returning({ id: githubInstallation.id });
  if (!removed) {
    throw notFound("Installation");
  }
  return removed;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const accessTokenResponse = z.object({ access_token: z.string().min(1) });

const userInstallationsResponse = z.object({
  installations: z.array(
    z.object({
      id: z.number(),
      account: z.object({ login: z.string() }).nullable(),
    })
  ),
});

type UserInstallation = z.infer<
  typeof userInstallationsResponse
>["installations"][number];

/**
 * Asks GitHub which installations the person who just installed the app
 * can see, using the OAuth code GitHub sends with the redirect. This stops
 * someone from linking an installation that isn't theirs by typing its id.
 */
async function installationsOfUser(
  config: GitHubConfig,
  code: string,
  fetchImpl: Fetch
): Promise<UserInstallation[]> {
  const tokenResponse = await fetchImpl(
    "https://github.com/login/oauth/access_token",
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        client_id: config.GITHUB_APP_CLIENT_ID,
        client_secret: config.GITHUB_APP_CLIENT_SECRET,
        code,
      }),
    }
  );
  const token = accessTokenResponse.safeParse(await tokenResponse.json());
  if (!token.success) {
    throw badRequest("GitHub didn't confirm the installation. Try again.");
  }
  const accessToken = token.data.access_token;
  const listResponse = await fetchImpl(
    "https://api.github.com/user/installations?per_page=100",
    {
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${accessToken}`,
        "x-github-api-version": "2022-11-28",
      },
    }
  );
  const list = userInstallationsResponse.safeParse(await listResponse.json());
  return list.success ? list.data.installations : [];
}

export interface CompleteInstallationInput {
  code: string;
  config: GitHubConfig;
  fetch?: Fetch;
  installationId: number;
  /** BETTER_AUTH_SECRET, which signs the state. */
  secret: string;
  /** Who is signed in to track0 in the browser GitHub redirected. */
  signedInUserId: string | null;
  state: string;
}

/**
 * Finishes connecting GitHub after the install redirect: checks the state,
 * that the person signed in is the one who started, that they're still a
 * workspace admin, and that GitHub says they can see this installation.
 * Returns the workspace's slug for the redirect.
 */
export async function completeGitHubInstallation(
  db: Database,
  input: CompleteInstallationInput
) {
  const state = readInstallState(input.secret, input.state);
  if (!state) {
    throw badRequest("This GitHub connection link expired. Start again.");
  }
  // The link can be forwarded, so only the person who started connecting
  // may finish. Otherwise an admin could send it to someone in another
  // workspace and have their GitHub organization linked to the admin's.
  if (state.userId !== input.signedInUserId) {
    throw badRequest(
      "Sign in to track0 as the person who started connecting GitHub, then try again."
    );
  }
  assertAdmin(await getMemberRole(db, state.workspaceId, state.userId));
  const visible = await installationsOfUser(
    input.config,
    input.code,
    input.fetch ?? fetch
  );
  const match = visible.find((entry) => entry.id === input.installationId);
  if (!match) {
    throw badRequest("Your GitHub account can't see that installation");
  }
  // Connecting again from the same workspace refreshes the row. An
  // installation already linked to another workspace stays there until
  // that workspace disconnects it.
  const saved = await db
    .insert(githubInstallation)
    .values({
      workspaceId: state.workspaceId,
      installationId: input.installationId,
      accountLogin: match.account?.login ?? "unknown",
      connectedById: state.userId,
    })
    .onConflictDoUpdate({
      target: githubInstallation.installationId,
      set: {
        accountLogin: match.account?.login ?? "unknown",
        connectedById: state.userId,
      },
      setWhere: eq(githubInstallation.workspaceId, state.workspaceId),
    })
    .returning({ id: githubInstallation.installationId });
  if (saved.length === 0) {
    throw badRequest(
      "This GitHub installation is already connected to another track0 workspace. Disconnect it there first."
    );
  }
  const [workspace] = await db
    .select({ slug: organization.slug })
    .from(organization)
    .where(eq(organization.id, state.workspaceId))
    .limit(1);
  return {
    workspaceId: state.workspaceId,
    slug: workspace?.slug ?? "",
    accountLogin: match.account?.login ?? "unknown",
  };
}

const IDENTIFIER_IN_TEXT =
  /(?:^|[^A-Za-z0-9])(?<key>[A-Za-z][A-Za-z0-9]{1,6})-(?<number>\d{1,9})(?![0-9])/gu;

/**
 * Issue identifiers in a branch name or title: "eng-142-fix-login" and
 * "ENG-142: Fix login" both give ENG-142.
 */
export function identifiersIn(...texts: string[]): string[] {
  const found = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(IDENTIFIER_IN_TEXT)) {
      const { key, number } = match.groups ?? {};
      if (key && number) {
        found.add(`${key.toUpperCase()}-${Number(number)}`);
      }
    }
  }
  return [...found];
}

const pullRequestPayload = z.object({
  action: z.string(),
  installation: z.object({ id: z.number() }).optional(),
  pull_request: z.object({
    draft: z.boolean().optional(),
    head: z.object({ ref: z.string() }),
    html_url: z.string(),
    merged: z.boolean().nullish(),
    merged_at: z.string().nullish(),
    number: z.number(),
    state: z.enum(["open", "closed"]),
    title: z.string(),
    user: z.object({ login: z.string() }).nullish(),
  }),
  repository: z.object({ full_name: z.string() }),
});

type PullRequestPayload = z.infer<typeof pullRequestPayload>;

const installationDeletedPayload = z.object({
  action: z.literal("deleted"),
  installation: z.object({ id: z.number() }),
});

function prState(pr: PullRequestPayload["pull_request"]) {
  if (pr.merged) {
    return "merged" as const;
  }
  if (pr.state === "closed") {
    return "closed" as const;
  }
  return pr.draft ? ("draft" as const) : ("open" as const);
}

export interface WebhookResult {
  issueIds: string[];
  workspaceId: string;
}

async function workspaceForInstallation(
  tx: Executor,
  installationId: number | undefined
) {
  if (!installationId) {
    return null;
  }
  const [row] = await tx
    .select({ workspaceId: githubInstallation.workspaceId })
    .from(githubInstallation)
    .where(eq(githubInstallation.installationId, installationId))
    .limit(1);
  return row?.workspaceId ?? null;
}

/** Moves an open issue to its team's first completed state (Done). */
async function completeIssue(
  tx: Executor,
  issueId: string,
  pullRequest: { number: number; repository: string }
) {
  const [current] = await tx
    .select()
    .from(issue)
    .where(eq(issue.id, issueId))
    .for("update");
  if (!current || current.completedAt || current.canceledAt) {
    return false;
  }
  const [done] = await tx
    .select({ id: workflowState.id })
    .from(workflowState)
    .where(
      and(
        eq(workflowState.teamId, current.teamId),
        eq(workflowState.category, "completed")
      )
    )
    .orderBy(asc(workflowState.position))
    .limit(1);
  if (!done) {
    return false;
  }
  await tx
    .update(issue)
    .set({
      stateId: done.id,
      sortOrder: await topOfColumnKey(tx, current.teamId, done.id),
      ...lifecycleFor("completed", current, new Date()),
    })
    .where(eq(issue.id, current.id));
  await tx.insert(issueEvent).values({
    workspaceId: current.workspaceId,
    issueId: current.id,
    actorId: null,
    type: "state_changed",
    data: { from: current.stateId, to: done.id, pullRequest },
  });
  return true;
}

/** Links a pull request to the issues its branch or title names. */
async function handlePullRequest(
  db: Database,
  payload: PullRequestPayload
): Promise<WebhookResult | null> {
  return await db.transaction(async (tx) => {
    const workspaceId = await workspaceForInstallation(
      tx,
      payload.installation?.id
    );
    if (!workspaceId) {
      return null;
    }
    const pr = payload.pull_request;
    const repository = payload.repository.full_name;
    const identifiers = identifiersIn(pr.head.ref, pr.title);
    const named =
      identifiers.length > 0
        ? await tx
            .select({ id: issue.id })
            .from(issue)
            .innerJoin(team, eq(team.id, issue.teamId))
            .where(
              and(
                eq(issue.workspaceId, workspaceId),
                inArray(
                  sql<string>`${team.key} || '-' || ${issue.number}`,
                  identifiers
                )
              )
            )
        : [];
    const fields = {
      title: pr.title.slice(0, 500),
      url: pr.html_url,
      branch: pr.head.ref,
      authorLogin: pr.user?.login ?? null,
      state: prState(pr),
      mergedAt: pr.merged_at ? new Date(pr.merged_at) : null,
    };
    const inserted =
      named.length > 0
        ? await tx
            .insert(issuePullRequest)
            .values(
              named.map((row) => ({
                workspaceId,
                issueId: row.id,
                repository,
                number: pr.number,
                ...fields,
              }))
            )
            .onConflictDoNothing()
            .returning({ issueId: issuePullRequest.issueId })
        : [];
    if (inserted.length > 0) {
      await tx.insert(issueEvent).values(
        inserted.map((row) => ({
          workspaceId,
          issueId: row.issueId,
          actorId: null,
          type: "pull_request_linked",
          data: { repository, number: pr.number, url: pr.html_url },
        }))
      );
    }
    // Keep every issue already linked to this PR up to date.
    const linked = await tx
      .update(issuePullRequest)
      .set(fields)
      .where(
        and(
          eq(issuePullRequest.workspaceId, workspaceId),
          eq(issuePullRequest.repository, repository),
          eq(issuePullRequest.number, pr.number)
        )
      )
      .returning({ issueId: issuePullRequest.issueId });
    if (payload.action === "closed" && pr.merged) {
      // One at a time, so each issue gets its own place at the top of Done.
      await linked.reduce<Promise<void>>(
        (previous, row) =>
          previous.then(async () => {
            await completeIssue(tx, row.issueId, {
              repository,
              number: pr.number,
            });
          }),
        Promise.resolve()
      );
    }
    return {
      workspaceId,
      issueIds: [...new Set(linked.map((row) => row.issueId))],
    };
  });
}

/**
 * Handles one GitHub webhook delivery (already verified). Unknown events
 * and installations no workspace has connected are ignored.
 */
export async function handleGitHubWebhook(
  db: Database,
  event: string,
  payload: unknown
): Promise<WebhookResult | null> {
  if (event === "pull_request") {
    const parsed = pullRequestPayload.safeParse(payload);
    return parsed.success ? await handlePullRequest(db, parsed.data) : null;
  }
  if (event === "installation") {
    const parsed = installationDeletedPayload.safeParse(payload);
    if (parsed.success) {
      await db
        .delete(githubInstallation)
        .where(
          eq(githubInstallation.installationId, parsed.data.installation.id)
        );
    }
  }
  return null;
}

/** Pull requests linked to an issue, newest first. */
export function listIssuePullRequests(
  db: Executor,
  workspaceId: string,
  issueId: string
) {
  return db
    .select({
      id: issuePullRequest.id,
      repository: issuePullRequest.repository,
      number: issuePullRequest.number,
      title: issuePullRequest.title,
      url: issuePullRequest.url,
      branch: issuePullRequest.branch,
      authorLogin: issuePullRequest.authorLogin,
      state: issuePullRequest.state,
      mergedAt: issuePullRequest.mergedAt,
      updatedAt: issuePullRequest.updatedAt,
    })
    .from(issuePullRequest)
    .where(
      and(
        eq(issuePullRequest.workspaceId, workspaceId),
        eq(issuePullRequest.issueId, issueId)
      )
    )
    .orderBy(desc(issuePullRequest.updatedAt));
}
