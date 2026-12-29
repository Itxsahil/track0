import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { call } from "@orpc/server";
import { z } from "zod";

import type { Context } from "./context";
import type { KeyContext, Resolver } from "./key-resolver";
import { createResolver, PRIORITIES, priorityName } from "./key-resolver";
import { publicApiContext } from "./public-api";
import { appRouter } from "./routers/index";
import { displayFieldValue } from "./services/custom-fields";

/** Where the MCP server listens on the API server. */
export const MCP_PATH = "/mcp";

function json(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
  };
}

/** The short form of an issue that list and search results use. */
async function summarize(
  resolve: Resolver,
  row: {
    assigneeId: string | null;
    identifier: string;
    priority: number;
    stateName: string;
    title: string;
  }
) {
  return {
    identifier: row.identifier,
    title: row.title,
    state: row.stateName,
    priority: priorityName(row.priority),
    assignee: await resolve.personName(row.assigneeId),
  };
}

const priorityInput = z
  .enum(PRIORITIES)
  .describe("none, urgent, high, medium or low");

function registerTools(server: McpServer, context: KeyContext) {
  const resolve = createResolver(context);
  const { workspaceId } = resolve;
  const options = { context };

  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description:
        "Who this key acts as, and the workspace's teams with their workflow states. Call this first.",
      annotations: { readOnlyHint: true },
    },
    async () => {
      const teams = await resolve.loadTeams();
      return json({
        you: {
          name: context.session.user.name,
          id: context.session.user.id,
        },
        teams: await Promise.all(
          teams.map(async (row) => ({
            key: row.key,
            name: row.name,
            states: (await resolve.loadStates(row.id)).map(
              (state) => `${state.name} (${state.category})`
            ),
          }))
        ),
      });
    }
  );

  server.registerTool(
    "list_issues",
    {
      title: "List issues",
      description:
        'Issues in the workspace, optionally filtered. assignee takes "me", "unassigned", a name or an email. For anything more, use query (TQL).',
      inputSchema: {
        query: z
          .string()
          .max(1000)
          .optional()
          .describe(
            'TQL, combined with the other filters. key:value terms must all match: team:ENG state:"In Progress" assignee:me|none|name label:bug,regression priority:urgent,high is:open|closed|started|blocked|overdue|archived cycle:current project:Name parent:ENG-12 due:<2027-01-01 created:>-7d (last 7 days) estimate:>=3, a custom field by name ("Customer tier":Gold), and sort:priority|created|updated|due|title (-created reverses). Bare words search titles and descriptions. -term or NOT excludes, OR and parentheses combine.'
          ),
        team: z.string().optional().describe("Team key, such as ENG"),
        assignee: z.string().optional(),
        state: z
          .string()
          .optional()
          .describe("State name, such as In Progress; needs team"),
        priority: priorityInput.optional(),
        limit: z.int().min(1).max(200).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      const team = input.team ? await resolve.team(input.team) : undefined;
      if (input.state && !team) {
        throw new Error("Filtering by state needs a team");
      }
      const state =
        team && input.state
          ? await resolve.state(team.id, input.state)
          : undefined;
      const rows = await call(
        appRouter.issues.list,
        {
          workspaceId,
          query: input.query,
          teamId: team?.id,
          stateId: state?.id,
          assigneeId:
            input.assignee === undefined
              ? undefined
              : await resolve.person(input.assignee),
          priority:
            input.priority === undefined
              ? undefined
              : PRIORITIES.indexOf(input.priority),
          limit: input.limit ?? 50,
        },
        options
      );
      return json(
        await Promise.all(rows.map((row) => summarize(resolve, row)))
      );
    }
  );

  server.registerTool(
    "search_issues",
    {
      title: "Search issues",
      description:
        "Full-text search over titles, descriptions and comments, plus identifiers like ENG-12.",
      inputSchema: {
        query: z.string().min(1).max(200),
        limit: z.int().min(1).max(50).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      const rows = await call(
        appRouter.issues.search,
        { workspaceId, query: input.query, limit: input.limit ?? 20 },
        options
      );
      return json(
        await Promise.all(
          rows.map(async (row) => ({
            ...(await summarize(resolve, row)),
            snippet: row.snippet,
          }))
        )
      );
    }
  );

  server.registerTool(
    "get_issue",
    {
      title: "Get an issue",
      description:
        "Everything about one issue: description, properties, comments and relations.",
      inputSchema: { identifier: z.string().describe("Such as ENG-12") },
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      const found = await resolve.issue(input.identifier);
      const [comments, relations, labels, fields, values] = await Promise.all([
        call(
          appRouter.comments.list,
          { workspaceId, issueId: found.id },
          options
        ),
        call(
          appRouter.issues.relations,
          { workspaceId, issueId: found.id },
          options
        ),
        call(appRouter.labels.list, { workspaceId }, options),
        call(
          appRouter.fields.list,
          { workspaceId, teamId: found.teamId },
          options
        ),
        call(
          appRouter.fields.values,
          { workspaceId, issueId: found.id },
          options
        ),
      ]);
      const fieldValues = new Map(
        values.map((row) => [row.fieldId, row.value])
      );
      return json({
        ...(await summarize(resolve, found)),
        description: found.description,
        labels: labels
          .filter((label) => found.labelIds.includes(label.id))
          .map((label) => label.name),
        creator: await resolve.personName(found.creatorId),
        dueDate: found.dueDate,
        // Every field that applies, with null where it's not set.
        fields: Object.fromEntries(
          fields.map((field) => [
            field.name,
            displayFieldValue(field, fieldValues.get(field.id) ?? null),
          ])
        ),
        createdAt: found.createdAt,
        relations: relations.map((relation) => ({
          kind: relation.kind,
          identifier: relation.issue.identifier,
          title: relation.issue.title,
        })),
        comments: comments.map((row) => ({
          author: row.author?.name ?? null,
          createdAt: row.createdAt,
          body: row.body,
        })),
      });
    }
  );

  server.registerTool(
    "create_issue",
    {
      title: "Create an issue",
      description: "Creates an issue in a team. Description is Markdown.",
      inputSchema: {
        team: z.string().describe("Team key, such as ENG"),
        title: z.string().min(1).max(500),
        description: z.string().max(100_000).optional(),
        priority: priorityInput.optional(),
        assignee: z.string().optional(),
        state: z.string().optional(),
      },
    },
    async (input) => {
      const team = await resolve.team(input.team);
      const created = await call(
        appRouter.issues.create,
        {
          workspaceId,
          teamId: team.id,
          title: input.title,
          description: input.description,
          priority:
            input.priority === undefined
              ? undefined
              : PRIORITIES.indexOf(input.priority),
          assigneeId:
            input.assignee === undefined
              ? undefined
              : await resolve.person(input.assignee),
          stateId: input.state
            ? (await resolve.state(team.id, input.state)).id
            : undefined,
        },
        options
      );
      return json(await summarize(resolve, created));
    }
  );

  server.registerTool(
    "update_issue",
    {
      title: "Update an issue",
      description:
        "Changes an issue's title, description, state, priority or assignee. Only the fields you pass change.",
      inputSchema: {
        identifier: z.string().describe("Such as ENG-12"),
        title: z.string().min(1).max(500).optional(),
        description: z.string().max(100_000).optional(),
        state: z.string().optional(),
        priority: priorityInput.optional(),
        assignee: z
          .string()
          .nullable()
          .optional()
          .describe('"me", a name, an email, or null to unassign'),
      },
    },
    async (input) => {
      const found = await resolve.issue(input.identifier);
      const updated = await call(
        appRouter.issues.update,
        {
          workspaceId,
          issueId: found.id,
          title: input.title,
          description: input.description,
          stateId: input.state
            ? (await resolve.state(found.teamId, input.state)).id
            : undefined,
          priority:
            input.priority === undefined
              ? undefined
              : PRIORITIES.indexOf(input.priority),
          assigneeId:
            input.assignee === undefined
              ? undefined
              : await resolve.person(input.assignee),
        },
        options
      );
      return json(await summarize(resolve, updated));
    }
  );

  server.registerTool(
    "set_field",
    {
      title: "Set a custom field",
      description:
        "Sets one of an issue's custom fields by name, or clears it with null. Select fields take an option's name; get_issue lists the fields.",
      inputSchema: {
        identifier: z.string().describe("Such as ENG-12"),
        field: z.string().describe("The field's name, such as Severity"),
        value: z
          .union([z.string(), z.number(), z.boolean()])
          .nullable()
          .describe("Text, a number, true/false, YYYY-MM-DD, or an option"),
      },
    },
    async (input) => {
      const found = await resolve.issue(input.identifier);
      const fields = await call(
        appRouter.fields.list,
        { workspaceId, teamId: found.teamId },
        options
      );
      const field = fields.find(
        (entry) => entry.name.toLowerCase() === input.field.trim().toLowerCase()
      );
      if (!field) {
        throw new Error(
          `No field "${input.field}" on ${found.identifier}. Fields: ${fields.map((entry) => entry.name).join(", ") || "none"}`
        );
      }
      const result = await call(
        appRouter.fields.setValue,
        {
          workspaceId,
          issueId: found.id,
          fieldId: field.id,
          value: input.value,
        },
        options
      );
      return json({
        identifier: found.identifier,
        field: field.name,
        value: displayFieldValue(field, result.value),
      });
    }
  );

  server.registerTool(
    "add_comment",
    {
      title: "Comment on an issue",
      description: "Adds a Markdown comment to an issue.",
      inputSchema: {
        identifier: z.string().describe("Such as ENG-12"),
        body: z.string().min(1).max(50_000),
      },
    },
    async (input) => {
      const found = await resolve.issue(input.identifier);
      const created = await call(
        appRouter.comments.create,
        { workspaceId, issueId: found.id, body: input.body },
        options
      );
      return json({ commented: found.identifier, at: created.createdAt });
    }
  );

  server.registerTool(
    "list_notifications",
    {
      title: "List notifications",
      description:
        "Your inbox: issues assigned to you, comments and changes on issues you follow. Unread only unless all is true.",
      inputSchema: { all: z.boolean().optional() },
      annotations: { readOnlyHint: true },
    },
    async (input) => {
      const rows = await call(
        appRouter.notifications.list,
        { workspaceId, unreadOnly: !input.all },
        options
      );
      return json(
        rows.map((row) => ({
          id: row.id,
          identifier: row.identifier,
          title: row.issueTitle,
          summary: row.summary,
          read: row.readAt !== null,
          createdAt: row.createdAt,
        }))
      );
    }
  );

  server.registerTool(
    "mark_notifications_read",
    {
      title: "Mark notifications read",
      description:
        "Marks the given notifications read, or every notification if ids is left out.",
      inputSchema: { ids: z.array(z.uuid()).max(500).optional() },
    },
    async (input) => {
      await call(
        appRouter.notifications.mark,
        { workspaceId, notificationIds: input.ids, read: true },
        options
      );
      return json({ marked: input.ids?.length ?? "all" });
    }
  );
}

const UNAUTHORIZED_BODY = JSON.stringify({
  jsonrpc: "2.0",
  error: {
    code: -32_001,
    message:
      "Send a track0 API key as Authorization: Bearer t0_… (Settings → API keys)",
  },
  id: null,
});

/**
 * Handles one MCP request. The server is stateless: every request is
 * signed in with an API key and gets a fresh MCP server bound to that key's
 * workspace, so nothing is kept between requests.
 */
export async function handleMcpRequest(
  request: Request,
  base: Omit<Context, "session" | "apiKey">
): Promise<Response> {
  // A GET asks for a stream of messages from the server. There are none to
  // send, and an idle stream gets dropped, so clients would reconnect forever.
  if (request.method === "GET") {
    return new Response(null, {
      status: 405,
      headers: { allow: "POST, DELETE" },
    });
  }
  const context = await publicApiContext(base, request.headers);
  if (!(context.session && context.apiKey)) {
    return new Response(UNAUTHORIZED_BODY, {
      status: 401,
      headers: {
        "content-type": "application/json",
        "www-authenticate": 'Bearer realm="track0"',
      },
    });
  }
  const server = new McpServer(
    { name: "track0", version: "1.0.0" },
    {
      instructions:
        "track0 is an issue tracker. Issues are named like ENG-12 (team key and number). Call whoami first to see the teams and their states.",
    }
  );
  registerTools(server, {
    ...context,
    session: context.session,
    apiKey: context.apiKey,
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(request);
}
