import { z } from "zod";

import type {
  Fetch,
  ImportedCategory,
  ImportedIssue,
  IssuePages,
} from "./types";
import { ImportProblem, pagesFrom } from "./types";

const LINEAR_API = "https://api.linear.app/graphql";
const PAGE_SIZE = 50;

const ISSUES_QUERY = `
query TeamIssues($teamKey: String!, $after: String) {
  teams(filter: { key: { eq: $teamKey } }) {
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
          labels { nodes { name } }
          comments(first: 100) { nodes { body createdAt user { email name } } }
        }
      }
    }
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
  comments: z.object({
    nodes: z.array(
      z.object({
        body: z.string(),
        createdAt: z.coerce.date(),
        user: z.object({ email: z.string(), name: z.string() }).nullish(),
      })
    ),
  }),
});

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
  errors: z.array(z.object({ message: z.string() })).optional(),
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

function toImported(node: z.infer<typeof linearIssue>): ImportedIssue {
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
    comments: node.comments.nodes.map((comment) => ({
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
  const fetchPage = async (after: string | null) => {
    const response = await fetchImpl(LINEAR_API, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: source.apiKey,
      },
      body: JSON.stringify({
        query: ISSUES_QUERY,
        variables: { teamKey: source.teamKey, after },
      }),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ImportProblem("Linear didn't accept that API key");
    }
    const parsed = linearResponse.safeParse(await response.json());
    if (!parsed.success) {
      throw new ImportProblem("Linear sent a response track0 couldn't read");
    }
    const { data, errors } = parsed.data;
    if (errors?.length) {
      throw new ImportProblem(`Linear: ${errors[0]?.message ?? "error"}`);
    }
    const team = data?.teams.nodes[0];
    if (!team) {
      throw new ImportProblem(
        `Linear has no team with the key ${source.teamKey}`
      );
    }
    const { nodes, pageInfo } = team.issues;
    return {
      items: nodes.map(toImported),
      next: pageInfo.hasNextPage ? (pageInfo.endCursor ?? null) : null,
    };
  };
  return pagesFrom(fetchPage, null);
}
