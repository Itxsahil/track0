import { z } from "zod";

import type {
  Fetch,
  ImportedCategory,
  ImportedIssue,
  IssuePages,
} from "./types";
import { ImportProblem, pagesFrom } from "./types";

const LINEAR_API = "https://api.linear.app/graphql";
/*
 * Linear rejects queries above a complexity budget, and a nested list's
 * cost multiplies by its page size (50 when none is given). So issues and
 * their comments are fetched in separate queries, each with small,
 * explicit page sizes.
 */
const PAGE_SIZE = 50;
const LABELS_PER_ISSUE = 25;
const COMMENTS_PAGE_SIZE = 100;

const ISSUES_QUERY = `
query TeamIssues($teamKey: String!, $after: String) {
  teams(first: 1, filter: { key: { eq: $teamKey } }) {
    nodes {
      id
      issues(first: ${PAGE_SIZE}, after: $after, includeArchived: false, orderBy: createdAt) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id identifier title description priority estimate dueDate url
          createdAt startedAt completedAt canceledAt
          state { name type }
          assignee { email }
          parent { id }
          labels(first: ${LABELS_PER_ISSUE}) { nodes { name } }
        }
      }
    }
  }
}`;

/** Every comment on a page of issues, a page of comments at a time. */
const COMMENTS_QUERY = `
query IssueComments($issueIds: [ID!], $after: String) {
  comments(first: ${COMMENTS_PAGE_SIZE}, after: $after, filter: { issue: { id: { in: $issueIds } } }) {
    pageInfo { hasNextPage endCursor }
    nodes { body createdAt user { email name } issue { id } }
  }
}`;

const linearIssue = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullish(),
  priority: z.number().int().min(0).max(4).catch(0),
  estimate: z.number().nullish(),
  dueDate: z.string().nullish(),
  url: z.string().nullish(),
  createdAt: z.coerce.date(),
  startedAt: z.coerce.date().nullish(),
  completedAt: z.coerce.date().nullish(),
  canceledAt: z.coerce.date().nullish(),
  state: z.object({ name: z.string(), type: z.string() }),
  assignee: z.object({ email: z.string() }).nullish(),
  parent: z.object({ id: z.string() }).nullish(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
});

const linearComment = z.object({
  body: z.string(),
  createdAt: z.coerce.date(),
  user: z.object({ email: z.string(), name: z.string() }).nullish(),
  issue: z.object({ id: z.string() }).nullish(),
});

const graphqlErrors = z.array(z.object({ message: z.string() })).optional();

const commentsResponse = z.object({
  data: z
    .object({
      comments: z.object({
        pageInfo: z.object({
          hasNextPage: z.boolean(),
          endCursor: z.string().nullish(),
        }),
        nodes: z.array(linearComment),
      }),
    })
    .nullish(),
  errors: graphqlErrors,
});

type LinearComment = z.infer<typeof linearComment>;

const linearResponse = z.object({
  data: z
    .object({
      teams: z.object({
        nodes: z.array(
          z.object({
            issues: z.object({
              pageInfo: z.object({
                hasNextPage: z.boolean(),
                endCursor: z.string().nullish(),
              }),
              nodes: z.array(linearIssue),
            }),
          })
        ),
      }),
    })
    .nullish(),
  errors: graphqlErrors,
});

/** Linear's state types, mapped to track0 categories (triage → backlog). */
function categoryFor(type: string): ImportedCategory {
  switch (type) {
    case "unstarted":
    case "started":
    case "completed":
    case "canceled":
      return type;
    default:
      return "backlog";
  }
}

function toImported(
  node: z.infer<typeof linearIssue>,
  comments: LinearComment[]
): ImportedIssue {
  return {
    externalId: node.id,
    identifier: node.identifier,
    title: node.title,
    description: node.description ?? null,
    // Linear and track0 use the same scale: 0 none, 1 urgent … 4 low.
    priority: node.priority,
    estimate:
      typeof node.estimate === "number" ? Math.round(node.estimate) : null,
    dueDate: node.dueDate ?? null,
    url: node.url ?? null,
    createdAt: node.createdAt,
    startedAt: node.startedAt ?? null,
    completedAt: node.completedAt ?? null,
    canceledAt: node.canceledAt ?? null,
    stateName: node.state.name,
    stateCategory: categoryFor(node.state.type),
    assigneeEmail: node.assignee?.email ?? null,
    parentExternalId: node.parent?.id ?? null,
    labels: node.labels.nodes.map((label) => label.name),
    comments: comments.map((comment) => ({
      body: comment.body,
      createdAt: comment.createdAt,
      authorEmail: comment.user?.email ?? null,
      authorName: comment.user?.name ?? null,
    })),
  };
}

export interface LinearSource {
  /** A personal API key from Linear's settings (Security & access). */
  apiKey: string;
  fetch?: Fetch;
  /** The Linear team to copy, by its key, such as ENG. */
  teamKey: string;
}

/** Reads a Linear team's issues, oldest first, a page at a time. */
export function linearIssues(source: LinearSource): IssuePages {
  const fetchImpl = source.fetch ?? fetch;

  const ask = async (query: string, variables: Record<string, unknown>) => {
    const response = await fetchImpl(LINEAR_API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: source.apiKey,
      },
      body: JSON.stringify({ query, variables }),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ImportProblem("Linear didn't accept that API key");
    }
    return response.json();
  };

  const firstError = (errors: { message: string }[] | undefined) => {
    if (errors?.length) {
      throw new ImportProblem(`Linear: ${errors[0]?.message ?? "error"}`);
    }
  };

  /** All comments on these issues, by issue id, oldest first. */
  const commentsFor = async (issueIds: string[]) => {
    const byIssue = new Map<string, LinearComment[]>();
    const readFrom = async (after: string | null): Promise<void> => {
      const parsed = commentsResponse.safeParse(
        await ask(COMMENTS_QUERY, { issueIds, after })
      );
      if (!parsed.success) {
        throw new ImportProblem("Linear sent comments track0 couldn't read");
      }
      firstError(parsed.data.errors);
      const page = parsed.data.data?.comments;
      for (const comment of page?.nodes ?? []) {
        const issueId = comment.issue?.id;
        if (issueId) {
          byIssue.set(issueId, [...(byIssue.get(issueId) ?? []), comment]);
        }
      }
      if (page?.pageInfo.hasNextPage && page.pageInfo.endCursor) {
        await readFrom(page.pageInfo.endCursor);
      }
    };
    if (issueIds.length > 0) {
      await readFrom(null);
    }
    for (const list of byIssue.values()) {
      list.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    }
    return byIssue;
  };

  const fetchPage = async (after: string | null) => {
    const parsed = linearResponse.safeParse(
      await ask(ISSUES_QUERY, { teamKey: source.teamKey, after })
    );
    if (!parsed.success) {
      throw new ImportProblem("Linear sent a response track0 couldn't read");
    }
    const { data, errors } = parsed.data;
    firstError(errors);
    const team = data?.teams.nodes[0];
    if (!team) {
      throw new ImportProblem(
        `Linear has no team with the key ${source.teamKey}`
      );
    }
    const { nodes, pageInfo } = team.issues;
    const comments = await commentsFor(nodes.map((node) => node.id));
    return {
      items: nodes.map((node) => toImported(node, comments.get(node.id) ?? [])),
      next: pageInfo.hasNextPage ? (pageInfo.endCursor ?? null) : null,
    };
  };
  return pagesFrom(fetchPage, null);
}
