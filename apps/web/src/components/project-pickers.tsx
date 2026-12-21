"use client";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { BoxIcon, DiamondIcon, UsersIcon } from "lucide-react";

import type { Look } from "@/components/issue-pickers";
import { stopRowClick, triggerButton } from "@/components/issue-pickers";
import {
  PROJECT_STATUSES,
  ProjectStatusIcon,
  projectStatusLabel,
  useProject,
  useProjects,
} from "@/lib/projects";
import type { ProjectStatus } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

export function ProjectStatusPicker({
  status,
  onChange,
  look = "full",
}: {
  status: ProjectStatus;
  onChange: (status: ProjectStatus) => void;
  look?: Look;
}) {
  const label = projectStatusLabel(status);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, `Status: ${label}`)}
      >
        <ProjectStatusIcon status={status} />
        {look === "full" && label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-44" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Status</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(value) => {
              const next = PROJECT_STATUSES.find(
                (entry) => entry.value === value
              );
              if (next) {
                onChange(next.value);
              }
            }}
            value={status}
          >
            {PROJECT_STATUSES.map((entry) => (
              <DropdownMenuRadioItem key={entry.value} value={entry.value}>
                <ProjectStatusIcon status={entry.value} />
                {entry.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Picks the teams a project spans; at least one stays selected. */
export function TeamsPicker({
  teamIds,
  onChange,
}: {
  teamIds: string[];
  onChange: (teamIds: string[]) => void;
}) {
  const { teams } = useWorkspace();
  const selected = teams.filter((team) => teamIds.includes(team.id));
  const label =
    selected.length > 0
      ? selected.map((team) => team.key).join(", ")
      : "Pick teams";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={triggerButton("full", `Teams: ${label}`)}>
        <UsersIcon className="text-muted-foreground" />
        {label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Teams</DropdownMenuLabel>
          {teams.map((team) => {
            const checked = teamIds.includes(team.id);
            return (
              <DropdownMenuCheckboxItem
                checked={checked}
                closeOnClick={false}
                // Keep at least one team.
                disabled={checked && teamIds.length === 1}
                key={team.id}
                onCheckedChange={(next) =>
                  onChange(
                    next
                      ? [...teamIds, team.id]
                      : teamIds.filter((id) => id !== team.id)
                  )
                }
              >
                <span className="text-muted-foreground w-10 font-mono text-[10px]">
                  {team.key}
                </span>
                {team.name}
              </DropdownMenuCheckboxItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NO_PROJECT = "__no_project__";

/** Picks a project that the issue's team is part of. */
export function ProjectPicker({
  teamId,
  projectId,
  onChange,
  look = "icon",
}: {
  teamId: string;
  projectId: string | null;
  onChange: (projectId: string | null) => void;
  look?: Look;
}) {
  const projects = useProjects();
  const all = projects.data ?? [];
  const usable = all.filter(
    (project) =>
      project.teamIds.includes(teamId) &&
      project.status !== "completed" &&
      project.status !== "canceled"
  );
  const current = all.find((project) => project.id === projectId);
  const options =
    current && !usable.includes(current) ? [current, ...usable] : usable;
  const label = current ? current.name : "No project";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, `Project: ${label}`)}
      >
        <BoxIcon className="text-muted-foreground" />
        {look === "full" && label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-52" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {options.length > 0 ? "Project" : "No projects for this team yet"}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(value) =>
              onChange(value === NO_PROJECT ? null : String(value))
            }
            value={projectId ?? NO_PROJECT}
          >
            <DropdownMenuRadioItem value={NO_PROJECT}>
              No project
            </DropdownMenuRadioItem>
            {options.map((project) => (
              <DropdownMenuRadioItem key={project.id} value={project.id}>
                <ProjectStatusIcon status={project.status} />
                <span className="truncate">{project.name}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NO_MILESTONE = "__no_milestone__";

/** Picks a milestone of the given project; hidden when it has none. */
export function MilestonePicker({
  projectId,
  milestoneId,
  onChange,
  look = "full",
}: {
  projectId: string | null;
  milestoneId: string | null;
  onChange: (milestoneId: string | null) => void;
  look?: Look;
}) {
  const project = useProject(projectId);
  const milestones = project.data?.milestones ?? [];
  if (!projectId || milestones.length === 0) {
    return null;
  }
  const current = milestones.find((entry) => entry.id === milestoneId);
  const label = current ? current.name : "No milestone";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        onClick={stopRowClick}
        render={triggerButton(look, `Milestone: ${label}`)}
      >
        <DiamondIcon className="text-muted-foreground" />
        {look === "full" && label}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="min-w-48" onClick={stopRowClick}>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Milestone</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            onValueChange={(value) =>
              onChange(value === NO_MILESTONE ? null : String(value))
            }
            value={milestoneId ?? NO_MILESTONE}
          >
            <DropdownMenuRadioItem value={NO_MILESTONE}>
              No milestone
            </DropdownMenuRadioItem>
            {milestones.map((milestone) => (
              <DropdownMenuRadioItem key={milestone.id} value={milestone.id}>
                {milestone.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
