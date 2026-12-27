"use client";

import { BoxIcon } from "lucide-react";
import Link from "next/link";

import { CreateProjectDialog } from "@/components/create-project-dialog";
import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { ProgressBar } from "@/components/progress-bar";
import { Avatar } from "@/lib/issue-meta";
import {
  formatDay,
  ProjectStatusIcon,
  projectStatusLabel,
  useProjects,
} from "@/lib/projects";
import type { Project } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";

const CLOSED = new Set<Project["status"]>(["completed", "canceled"]);

function ProjectRow({ project }: { project: Project }) {
  const { workspace, members, teams } = useWorkspace();
  const lead = members.find((member) => member.id === project.leadId);
  const keys = teams
    .filter((team) => project.teamIds.includes(team.id))
    .map((team) => team.key);
  return (
    <Link
      className="hover:bg-muted/50 grid grid-cols-[1fr_6rem] items-center gap-4 border-b px-4 py-3 text-sm md:grid-cols-[1fr_7rem_6rem_7rem_11rem]"
      href={{ pathname: `/${workspace.slug}/projects/${project.id}` }}
    >
      <span className="flex min-w-0 items-center gap-2">
        <ProjectStatusIcon status={project.status} />
        <span className="truncate font-medium">{project.name}</span>
      </span>
      <span className="text-muted-foreground hidden truncate font-mono text-[11px] md:inline">
        {keys.join(" ")}
      </span>
      <span className="hidden items-center gap-1.5 text-xs md:flex">
        {lead ? <Avatar image={lead.image} name={lead.name} /> : null}
        <span className="text-muted-foreground truncate">
          {lead ? lead.name.split(" ")[0] : "No lead"}
        </span>
      </span>
      <span className="text-muted-foreground hidden text-xs md:inline">
        {project.targetDate
          ? formatDay(project.targetDate)
          : projectStatusLabel(project.status)}
      </span>
      <ProgressBar counts={project} />
    </Link>
  );
}

export default function ProjectsPage() {
  const projects = useProjects();
  const all = projects.data ?? [];
  const active = all.filter((project) => !CLOSED.has(project.status));
  const closed = all.filter((project) => CLOSED.has(project.status));

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Projects">
        <CreateProjectDialog />
      </PageHeader>
      {projects.data ? null : <Loader />}
      {projects.data && all.length === 0 ? (
        <div className="mx-auto grid max-w-sm justify-items-center gap-3 p-12 text-center text-sm">
          <BoxIcon className="text-muted-foreground size-6" />
          <p className="font-medium">No projects yet</p>
          <p className="text-muted-foreground text-xs">
            A project groups issues from one or more teams around a goal and a
            target date, with milestones along the way.
          </p>
        </div>
      ) : null}
      {active.map((project) => (
        <ProjectRow key={project.id} project={project} />
      ))}
      {closed.length > 0 ? (
        <>
          <h2 className="bg-muted/40 text-muted-foreground flex h-9 items-center border-b px-4 text-xs font-medium">
            Completed and canceled
          </h2>
          {closed.map((project) => (
            <ProjectRow key={project.id} project={project} />
          ))}
        </>
      ) : null}
    </div>
  );
}
