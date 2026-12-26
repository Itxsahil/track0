"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { DownloadIcon, KeyRoundIcon } from "lucide-react";
import { useState } from "react";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import type { AuditArea } from "@/lib/audit";
import { AUDIT_AREAS, auditCsv, describeAudit } from "@/lib/audit";
import { Avatar } from "@/lib/issue-meta";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const PAGE_SIZE = 50;

const exact = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

function when(value: Date | string) {
  const date = new Date(value);
  const seconds = Math.round((date.getTime() - Date.now()) / 1000);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) {
      return relative.format(Math.round(seconds / size), unit);
    }
  }
  return "just now";
}

function download(name: string, contents: string) {
  const url = URL.createObjectURL(new Blob([contents], { type: "text/csv" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function isArea(value: string): value is AuditArea {
  return AUDIT_AREAS.some(([area]) => area === value);
}

export default function AuditLogPage() {
  const { workspace, members, me } = useWorkspace();
  const [area, setArea] = useState<AuditArea | "">("");
  const [actorId, setActorId] = useState("");
  const myRole = members.find((entry) => entry.id === me.id)?.role ?? "";
  const canRead = myRole.startsWith("owner") || myRole.startsWith("admin");

  const log = useInfiniteQuery({
    ...orpc.auditLog.list.infiniteOptions({
      input: (cursor: string | undefined) => ({
        workspaceId: workspace.id,
        area: area || undefined,
        actorId: actorId || undefined,
        cursor,
        limit: PAGE_SIZE,
      }),
      initialPageParam: undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
    }),
    enabled: canRead,
  });
  const entries = log.isSuccess
    ? log.data.pages.flatMap((page) => page.entries)
    : [];
  const people = members.filter((entry) => !entry.isAgent);

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Audit log">
        <Button
          disabled={entries.length === 0}
          onClick={() =>
            download(`${workspace.slug}-audit-log.csv`, auditCsv(entries))
          }
          size="sm"
          variant="outline"
        >
          <DownloadIcon /> Download CSV
        </Button>
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid max-w-5xl gap-4 p-6">
          <p className="text-muted-foreground text-xs">
            Who changed members, roles, teams, workflows, keys, webhooks and
            other settings, and from where. Issue changes are in each issue's
            history. Entries are kept for good and can't be edited.
          </p>
          {canRead ? (
            <>
              <div className="flex gap-2">
                <select
                  aria-label="Area"
                  className="border-input bg-background h-8 rounded-md border px-2 text-xs"
                  onChange={(event) =>
                    setArea(
                      isArea(event.target.value) ? event.target.value : ""
                    )
                  }
                  value={area}
                >
                  <option value="">Everything</option>
                  {AUDIT_AREAS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Person"
                  className="border-input bg-background h-8 rounded-md border px-2 text-xs"
                  onChange={(event) => setActorId(event.target.value)}
                  value={actorId}
                >
                  <option value="">Anyone</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </select>
              </div>
              {log.isFetching && entries.length === 0 ? <Loader /> : null}
              {log.isSuccess && entries.length === 0 ? (
                <p className="text-muted-foreground py-6 text-center text-sm">
                  Nothing recorded
                  {area || actorId ? " for these filters" : " yet"}.
                </p>
              ) : null}
              {entries.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full border-t text-sm">
                    <thead className="text-muted-foreground text-left text-xs">
                      <tr className="border-b">
                        <th className="py-2 pr-3 font-normal">When</th>
                        <th className="py-2 pr-3 font-normal">Who</th>
                        <th className="py-2 pr-3 font-normal">What</th>
                        <th className="py-2 font-normal">From</th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((entry) => (
                        <tr className="border-b align-top" key={entry.id}>
                          <td
                            className="text-muted-foreground py-2 pr-3 text-xs whitespace-nowrap"
                            title={exact.format(new Date(entry.createdAt))}
                          >
                            {when(entry.createdAt)}
                          </td>
                          <td className="py-2 pr-3">
                            <span className="flex items-center gap-2 whitespace-nowrap">
                              <Avatar name={entry.actorName ?? "track0"} />
                              {entry.actorName ?? "track0"}
                            </span>
                            {entry.apiKeyName ? (
                              <span className="text-muted-foreground mt-0.5 flex items-center gap-1 pl-7 text-[11px]">
                                <KeyRoundIcon className="size-3" />
                                via {entry.apiKeyName}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-2 pr-3">{describeAudit(entry)}</td>
                          <td
                            className="text-muted-foreground py-2 font-mono text-xs"
                            title={entry.userAgent ?? undefined}
                          >
                            {entry.ip ?? "–"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {log.hasNextPage ? (
                <Button
                  className="justify-self-start"
                  disabled={log.isFetchingNextPage}
                  onClick={() => log.fetchNextPage()}
                  size="sm"
                  variant="outline"
                >
                  Load more
                </Button>
              ) : null}
            </>
          ) : (
            <p className="text-sm">
              Only workspace owners and admins can read the audit log.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
