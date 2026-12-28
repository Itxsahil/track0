import { listMethods } from "@/lib/sign-in-labels";

/** An audit log entry, as auditLog.list returns it. */
export interface AuditEntry {
  action: string;
  actorName: string | null;
  apiKeyName: string | null;
  apiKeyPrefix: string | null;
  createdAt: Date | string;
  data: Record<string, unknown>;
  id: string;
  ip: string | null;
  targetName: string | null;
  userAgent: string | null;
}

/** The areas to filter by, with their labels. */
export const AUDIT_AREAS = [
  ["workspace", "Workspace"],
  ["member", "Members"],
  ["team", "Teams"],
  ["workflow", "Workflow"],
  ["label", "Labels"],
  ["field", "Custom fields"],
  ["api_key", "API keys"],
  ["agent", "Agents"],
  ["webhook", "Webhooks"],
  ["integration", "Integrations"],
  ["import", "Imports"],
  ["sso", "SSO"],
  ["automation", "Automations"],
] as const;

export type AuditArea = (typeof AUDIT_AREAS)[number][0];

const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

const SOURCES: Record<string, string> = { linear: "Linear", jira: "Jira" };

type Describe = (target: string, data: Record<string, unknown>) => string;

const strings = (value: unknown) =>
  Array.isArray(value) ? value.map(text).filter(Boolean) : [];

/** "approved the domain acme.com; allowed only Google or SSO". */
function describeSecurity(data: Record<string, unknown>) {
  const parts: string[] = [];
  const added = strings(data.domainsAdded);
  const removed = strings(data.domainsRemoved);
  if (added.length) {
    parts.push(`approved the domain ${added.join(", ")}`);
  }
  if (removed.length) {
    parts.push(`stopped approving ${removed.join(", ")}`);
  }
  if (!(added.length || removed.length)) {
    const methods = strings(data.allowedMethods);
    parts.push(
      methods.length
        ? `allowed signing in only with ${listMethods(methods)}`
        : "allowed every way to sign in"
    );
  }
  return parts.join("; ");
}

const SENTENCES: Record<string, Describe> = {
  "member.invited": (target, data) =>
    `invited ${target} as ${text(data.role) || "member"}`,
  "member.invitation_canceled": (target) =>
    `canceled the invitation for ${target}`,
  "member.joined": (_target, data) =>
    `joined as ${text(data.role) || "member"}${data.via === "sso" ? " through SSO" : ""}`,
  "member.role_changed": (target, data) =>
    data.from
      ? `changed the role of ${target} from ${text(data.from)} to ${text(data.to)}`
      : `changed the role of ${target} to ${text(data.to)}`,
  "member.removed": (target) => `removed ${target} from the workspace`,
  "member.left": () => "left the workspace",
  "workspace.created": (target) => `created the workspace ${target}`,
  "workspace.updated": (_target, data) =>
    `changed the workspace's ${Object.keys(data).join(" and ") || "settings"}`,
  "team.created": (target, data) =>
    `created the ${data.private ? "private " : ""}team ${target}`,
  "team.privacy_changed": (target, data) =>
    `made ${target} ${data.private ? "private" : "public"}`,
  "team.member_added": (target, data) =>
    `added ${text(data.member)} to ${target}`,
  "team.member_removed": (target, data) =>
    `removed ${text(data.member)} from ${target}`,
  "team.cycles_changed": (target) => `changed the cycle settings of ${target}`,
  "automation.created": (target) => `created the automation ${target}`,
  "automation.updated": (target) => `changed the automation ${target}`,
  "automation.toggled": (target, data) =>
    `turned ${data.enabled ? "on" : "off"} the automation ${target}`,
  "automation.deleted": (target) => `deleted the automation ${target}`,
  "team.triage_changed": (target, data) =>
    `turned triage ${data.triageEnabled ? "on" : "off"} for ${target}`,
  "team.sla_changed": (target) => `changed the SLAs of ${target}`,
  "workflow.state_created": (target, data) =>
    `added the state ${target} to ${text(data.team)}`,
  "workflow.state_changed": (target, data) =>
    `changed the state ${target} in ${text(data.team)}`,
  "workflow.state_deleted": (target, data) =>
    `deleted the state ${target} in ${text(data.team)}${
      data.movedIssues
        ? `, moving ${text(data.movedIssues)} issues to ${text(data.movedTo)}`
        : ""
    }`,
  "label.created": (target) => `created the label ${target}`,
  "label.changed": (target) => `changed the label ${target}`,
  "label.deleted": (target) => `deleted the label ${target}`,
  "field.created": (target, data) =>
    `created the ${text(data.type)} field ${target}`,
  "field.changed": (target) => `changed the field ${target}`,
  "field.deleted": (target) => `deleted the field ${target}`,
  "api_key.created": (target, data) =>
    data.agent
      ? `created the API key ${target} for ${text(data.agent)}`
      : `created the API key ${target}`,
  "api_key.revoked": (target) => `revoked the API key ${target}`,
  "agent.created": (target) => `added the agent ${target}`,
  "agent.removed": (target) => `removed the agent ${target}`,
  "workspace.security_changed": (_target, data) => describeSecurity(data),
  "member.joined_by_domain": (target, data) =>
    `joined through an approved domain${target ? ` (${target})` : ""}${data.email ? `, as ${text(data.email)}` : ""}`,
  "webhook.created": (target) => `added a webhook to ${target}`,
  "webhook.changed": (target) => `changed the webhook to ${target}`,
  "webhook.deleted": (target) => `deleted the webhook to ${target}`,
  "webhook.secret_revealed": () => "revealed a webhook's signing secret",
  "webhook.secret_rotated": () => "rotated a webhook's signing secret",
  "integration.github_connected": (target) =>
    `connected GitHub (${target || "an account"})`,
  "integration.github_disconnected": () => "disconnected GitHub",
  "sso.provider_added": (target, data) =>
    `added ${data.type === "oidc" ? "an OpenID Connect" : "a SAML"} SSO connection for ${target}`,
  "sso.provider_changed": (target) =>
    `changed the SSO connection for ${target}`,
  "sso.provider_removed": (target) =>
    `removed the SSO connection for ${target}`,
  "sso.domain_verified": (target) => `verified ${target} for SSO`,
  "import.started": (target, data) =>
    `started importing ${target} from ${SOURCES[text(data.source)] ?? text(data.source)} into ${text(data.team)}`,
};

/** "changed Bob Kahn's role from member to admin", for an entry. */
export function describeAudit(entry: AuditEntry): string {
  const target = entry.targetName ?? "something";
  const sentence = SENTENCES[entry.action];
  return sentence ? sentence(target, entry.data) : `${entry.action} ${target}`;
}

const NEEDS_CSV_QUOTES = /[",\n]/u;

const csvCell = (value: string) =>
  NEEDS_CSV_QUOTES.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** The entries as CSV, for a spreadsheet or another system. */
export function auditCsv(entries: AuditEntry[]): string {
  const header = [
    "time",
    "actor",
    "api_key",
    "action",
    "description",
    "target",
    "ip",
    "user_agent",
  ];
  const rows = entries.map((entry) => [
    new Date(entry.createdAt).toISOString(),
    entry.actorName ?? "",
    entry.apiKeyName
      ? `${entry.apiKeyName} (${entry.apiKeyPrefix ?? ""}…)`
      : "",
    entry.action,
    describeAudit(entry),
    entry.targetName ?? "",
    entry.ip ?? "",
    entry.userAgent ?? "",
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}
