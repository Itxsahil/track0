import { z } from "zod";

import { adfToMarkdown } from "./adf";
import type {
  Fetch,
  ImportedCategory,
  ImportedIssue,
  IssuePages,
} from "./types";
import { ImportProblem, pagesFrom } from "./types";

const PAGE_SIZE = 50;
const SITE_PATTERN = /^https:\/\/[a-z0-9][a-z0-9-]*\.atlassian\.net$/u;
const CANCELED_NAME = /cancel|won.?t|declin|reject|invalid|duplicate/iu;
const BACKLOG_NAME = /backlog/iu;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/u;
const TRAILING_SLASHES = /\/+$/u;
const FIELDS = [
  "summary",
  "description",
  "status",
  "priority",
  "assignee",
  "labels",
  "duedate",
  "created",
  "resolutiondate",
  "parent",
  "comment",
];

/**
 * Only Jira Cloud sites, so the importer can't be pointed at an address
 * inside the server's network.
 */
export function normalizeJiraSite(site: string): string {
  const trimmed = site.trim().replace(TRAILING_SLASHES, "").toLowerCase();
  const withScheme = trimmed.startsWith("https://")
    ? trimmed
    : `https://${trimmed}`;
  if (!SITE_PATTERN.test(withScheme)) {
    throw new ImportProblem(
      "Use your Jira Cloud address, such as https://acme.atlassian.net"
    );
  }
  return withScheme;
}

const jiraIssue = z.object({
  id: z.string(),
  key: z.string(),
  fields: z.object({
    summary: z.string().catch(""),
    description: z.unknown().optional(),
    status: z.object({
      name: z.string(),
      statusCategory: z.object({ key: z.string() }).optional(),
    }),
    priority: z.object({ name: z.string() }).nullish(),
    assignee: z.object({ emailAddress: z.string().optional() }).nullish(),
    labels: z.array(z.string()).catch([]),
    duedate: z.string().nullish(),
    created: z.coerce.date(),
    resolutiondate: z.coerce.date().nullish(),
    parent: z.object({ id: z.string() }).nullish(),
    comment: z
      .object({
        comments: z.array(
          z.object({
            body: z.unknown(),
            created: z.coerce.date(),
            author: z
              .object({
                emailAddress: z.string().optional(),
                displayName: z.string().optional(),
              })
              .nullish(),
          })
        ),
      })
      .nullish(),
  }),
});

const searchResponse = z.object({
  issues: z.array(jiraIssue),
  nextPageToken: z.string().nullish(),
  isLast: z.boolean().optional(),
});

/** Jira's priority names on track0's scale. */
function priorityFor(name: string | undefined): number {
  switch (name?.toLowerCase()) {
    case "highest":
    case "blocker":
    case "critical":
      return 1;
    case "high":
    case "major":
      return 2;
    case "medium":
      return 3;
    case "low":
    case "lowest":
    case "minor":
    case "trivial":
      return 4;
    default:
      return 0;
  }
}

function categoryFor(name: string, categoryKey: string | undefined) {
  if (categoryKey === "done") {
    return CANCELED_NAME.test(name) ? "canceled" : "completed";
  }
  if (categoryKey === "indeterminate") {
    return "started";
  }
  return BACKLOG_NAME.test(name) ? "backlog" : "unstarted";
}

function toImported(
  node: z.infer<typeof jiraIssue>,
  site: string
): ImportedIssue {
  const { fields } = node;
  const stateCategory: ImportedCategory = categoryFor(
    fields.status.name,
    fields.status.statusCategory?.key
  );
  const resolved = fields.resolutiondate ?? null;
  // Jira ids are only unique within one site.
  const host = new URL(site).hostname;
  return {
    externalId: `${host}:${node.id}`,
    identifier: node.key,
    title: fields.summary || node.key,
    description: adfToMarkdown(fields.description),
    priority: priorityFor(fields.priority?.name),
    estimate: null,
    dueDate: fields.duedate ?? null,
    url: `${site}/browse/${node.key}`,
    createdAt: fields.created,
    startedAt: null,
    completedAt: stateCategory === "completed" ? resolved : null,
    canceledAt: stateCategory === "canceled" ? resolved : null,
    stateName: fields.status.name,
    stateCategory,
    assigneeEmail: fields.assignee?.emailAddress ?? null,
    parentExternalId: fields.parent ? `${host}:${fields.parent.id}` : null,
    labels: fields.labels,
    comments: (fields.comment?.comments ?? []).map((comment) => ({
      body: adfToMarkdown(comment.body) ?? "",
      createdAt: comment.created,
      authorEmail: comment.author?.emailAddress ?? null,
      authorName: comment.author?.displayName ?? null,
    })),
  };
}

export interface JiraSource {
  /** An API token from id.atlassian.com, for the account in `email`. */
  apiToken: string;
  email: string;
  fetch?: Fetch;
  /** The project key, such as PROJ. */
  projectKey: string;
  /** https://<name>.atlassian.net */
  site: string;
}

/** Reads a Jira Cloud project's issues, oldest first, a page at a time. */
export function jiraIssues(source: JiraSource): IssuePages {
  const fetchImpl = source.fetch ?? fetch;
  const auth = Buffer.from(`${source.email}:${source.apiToken}`).toString(
    "base64"
  );
  // Checked when the first page is read, so a bad value fails the job.
  const fetchPage = async (nextPageToken: string | null) => {
    const site = normalizeJiraSite(source.site);
    if (!PROJECT_KEY.test(source.projectKey)) {
      throw new ImportProblem("A Jira project key looks like PROJ");
    }
    const response = await fetchImpl(`${site}/rest/api/3/search/jql`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Basic ${auth}`,
      },
      body: JSON.stringify({
        jql: `project = "${source.projectKey}" ORDER BY created ASC`,
        fields: FIELDS,
        maxResults: PAGE_SIZE,
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ImportProblem("Jira didn't accept that email and API token");
    }
    if (response.status === 400 || response.status === 404) {
      throw new ImportProblem(
        `Jira couldn't find the project ${source.projectKey}`
      );
    }
    const parsed = searchResponse.safeParse(await response.json());
    if (!parsed.success) {
      throw new ImportProblem("Jira sent a response track0 couldn't read");
    }
    const { issues, isLast, nextPageToken: next } = parsed.data;
    return {
      items: issues.map((node) => toImported(node, site)),
      next: isLast === true ? null : (next ?? null),
    };
  };
  return pagesFrom(fetchPage, null);
}
