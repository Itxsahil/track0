import { priorityLabel } from "@/lib/issue-meta";
import type {
  Automation,
  Label,
  Member,
  Team,
  WorkflowState,
} from "@/lib/types";

export type Trigger = Automation["trigger"];
export type AutomationAction = Automation["actions"][number];
export type TriggerConfig = Automation["triggerConfig"];
export type Category = NonNullable<TriggerConfig["category"]>;

export const TRIGGERS: { value: Trigger; label: string }[] = [
  { value: "issue_created", label: "An issue is created" },
  { value: "status_changed", label: "An issue changes status" },
  { value: "priority_changed", label: "Priority changes" },
  { value: "label_added", label: "A label is added" },
  { value: "assignee_changed", label: "The assignee changes" },
  { value: "commented", label: "Someone comments" },
  { value: "stale", label: "An issue hasn't changed for days" },
];

export const CATEGORIES: { value: Category; label: string }[] = [
  { value: "backlog", label: "a backlog status" },
  { value: "unstarted", label: "an unstarted status (Todo)" },
  { value: "started", label: "a started status (In Progress)" },
  { value: "completed", label: "a completed status (Done)" },
  { value: "canceled", label: "a canceled status" },
];

export const ACTION_TYPES: {
  value: AutomationAction["type"];
  label: string;
}[] = [
  { value: "set_status", label: "Set status" },
  { value: "set_priority", label: "Set priority" },
  { value: "assign", label: "Assign to" },
  { value: "assign_creator", label: "Assign to its creator" },
  { value: "add_label", label: "Add label" },
  { value: "remove_label", label: "Remove label" },
  { value: "comment", label: "Comment" },
  { value: "archive", label: "Archive" },
];

export interface Names {
  labels: Label[];
  members: Member[];
  states: WorkflowState[];
  teams: Team[];
}

const categoryLabel = (value: string | undefined) =>
  CATEGORIES.find((entry) => entry.value === value)?.label ?? "any status";
const labelName = (names: Names, id: string | undefined) =>
  names.labels.find((entry) => entry.id === id)?.name ?? "a deleted label";

/** "When an issue moves to a completed status", and so on. */
export function describeTrigger(
  rule: Pick<Automation, "trigger" | "triggerConfig">,
  names: Names
) {
  const config = rule.triggerConfig;
  switch (rule.trigger) {
    case "issue_created":
      return "When an issue is created";
    case "status_changed":
      return config.category
        ? `When an issue moves to ${categoryLabel(config.category)}`
        : "When an issue changes status";
    case "priority_changed":
      return config.priority === undefined
        ? "When priority changes"
        : `When priority becomes ${priorityLabel(config.priority)}`;
    case "label_added":
      return config.labelId
        ? `When the label ${labelName(names, config.labelId)} is added`
        : "When a label is added";
    case "assignee_changed":
      if (config.assignee === "none") {
        return "When an issue is unassigned";
      }
      return config.assignee === "anyone"
        ? "When an issue is assigned"
        : "When the assignee changes";
    case "commented":
      return "When someone comments";
    case "stale":
      return `When an issue hasn't changed for ${config.days ?? "?"} days`;
    default:
      return "When something happens";
  }
}

/** "Assign to Oscar", "Move to Done", and so on. */
export function describeAction(action: AutomationAction, names: Names) {
  switch (action.type) {
    case "set_status":
      return "stateId" in action
        ? `Move to ${names.states.find((state) => state.id === action.stateId)?.name ?? "a deleted status"}`
        : `Move to ${categoryLabel(action.category)}`;
    case "set_priority":
      return `Set priority to ${priorityLabel(action.priority)}`;
    case "assign":
      return action.userId
        ? `Assign to ${names.members.find((member) => member.id === action.userId)?.name ?? "someone who left"}`
        : "Unassign";
    case "assign_creator":
      return "Assign to its creator";
    case "add_label":
      return `Add the label ${labelName(names, action.labelId)}`;
    case "remove_label":
      return `Remove the label ${labelName(names, action.labelId)}`;
    case "comment":
      return `Comment “${action.body.length > 60 ? `${action.body.slice(0, 57)}…` : action.body}”`;
    case "archive":
      return "Archive it";
    default:
      return "Do something";
  }
}

/** A sensible starting value for each action type. */
export function blankAction(type: AutomationAction["type"]): AutomationAction {
  switch (type) {
    case "set_status":
      return { type, category: "started" };
    case "set_priority":
      return { type, priority: 2 };
    case "assign":
      return { type, userId: null };
    case "add_label":
    case "remove_label":
      return { type, labelId: "" };
    case "comment":
      return { type, body: "" };
    case "assign_creator":
      return { type: "assign_creator" };
    default:
      return { type: "archive" };
  }
}
