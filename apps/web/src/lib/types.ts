import type { InferRouterOutputs } from "@orpc/server";
import type { AppRouter } from "@track0/api/routers/index";

export type Outputs = InferRouterOutputs<AppRouter>;

export type Issue = Outputs["issues"]["list"][number];
/** One issue as its page loads it, with its custom field values. */
export type IssueDetail = Outputs["issues"]["get"];
export type IssueActivity = Outputs["issues"]["activity"][number];
export type Team = Outputs["teams"]["list"][number];
export type WorkflowState = Outputs["teams"]["states"][number];
export type Member = Outputs["workspaces"]["members"][number];
export type Label = Outputs["labels"]["list"][number];
export type Comment = Outputs["comments"]["list"][number];
export type Cycle = Outputs["cycles"]["list"][number];
export type Project = Outputs["projects"]["list"][number];
export type ProjectDetail = Outputs["projects"]["get"];
export type Milestone = ProjectDetail["milestones"][number];
export type ProjectStatus = Project["status"];
export type Notification = Outputs["notifications"]["list"][number];
export type IssueRelation = Outputs["issues"]["relations"][number];
export type SavedView = Outputs["views"]["list"][number];
export type StateCategory = WorkflowState["category"];
export type InsightsOverview = Outputs["insights"]["overview"];
export type CycleBurndown = Outputs["insights"]["burndown"];
export type Automation = Outputs["automations"]["list"][number];
export type AutomationRun = Outputs["automations"]["runs"][number];
export type CustomField = Outputs["fields"]["list"][number];
