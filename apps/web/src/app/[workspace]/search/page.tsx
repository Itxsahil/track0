"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { MessageSquareIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import Loader from "@/components/loader";
import { PageHeader } from "@/components/page-header";
import { StateIcon } from "@/lib/issue-meta";
import { useWorkspace } from "@/lib/workspace";
import { orpc } from "@/utils/orpc";

const HIGHLIGHT_START = "\u0002";
const HIGHLIGHT_END = "\u0003";
const SEARCH_DELAY_MS = 200;

interface SnippetPart {
  hit: boolean;
  /** Where the part starts in the snippet; unique, so it serves as a key. */
  start: number;
  text: string;
}

/** Splits a server snippet into plain and highlighted parts. */
function snippetParts(text: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let start = 0;
  for (const [index, chunk] of text.split(HIGHLIGHT_START).entries()) {
    const [hit = "", rest = ""] =
      index === 0 ? ["", chunk] : chunk.split(HIGHLIGHT_END);
    if (hit) {
      parts.push({ text: hit, hit: true, start });
      start += hit.length;
    }
    if (rest) {
      parts.push({ text: rest, hit: false, start });
      start += rest.length;
    }
  }
  return parts;
}

/** Renders a server snippet, bolding the matched words. */
function Snippet({ text }: { text: string }) {
  return (
    <span className="text-muted-foreground line-clamp-1 text-xs">
      {snippetParts(text).map((part) =>
        part.hit ? (
          <mark
            className="text-foreground bg-transparent font-medium"
            key={part.start}
          >
            {part.text}
          </mark>
        ) : (
          <span key={part.start}>{part.text}</span>
        )
      )}
    </span>
  );
}

function SearchResults() {
  const params = useSearchParams();
  const { workspace, teams } = useWorkspace();
  const [text, setText] = useState(params.get("q") ?? "");
  const [teamId, setTeamId] = useState("");
  const [query, setQuery] = useState(text.trim());

  useEffect(() => {
    const timer = setTimeout(() => {
      const next = text.trim();
      setQuery(next);
      // Keep the query in the URL so the results can be shared or reloaded.
      const url = new URLSearchParams(params);
      if (next) {
        url.set("q", next);
      } else {
        url.delete("q");
      }
      window.history.replaceState(null, "", `?${url.toString()}`);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, params]);

  const results = useQuery({
    ...orpc.issues.search.queryOptions({
      input: {
        workspaceId: workspace.id,
        query,
        teamId: teamId || undefined,
        includeArchived: true,
      },
    }),
    enabled: query.length > 0,
    placeholderData: keepPreviousData,
  });

  return (
    <div className="flex h-full flex-col">
      <PageHeader title="Search" />
      <div className="flex items-center gap-2 border-b px-4 py-2">
        <SearchIcon className="text-muted-foreground size-4" />
        <input
          aria-label="Search issues"
          autoFocus
          className="placeholder:text-muted-foreground flex-1 bg-transparent text-sm outline-none"
          onChange={(event) => setText(event.target.value)}
          placeholder="Search titles, descriptions and comments, or type ENG-142"
          value={text}
        />
        <select
          aria-label="Team"
          className="text-muted-foreground bg-transparent text-xs outline-none"
          onChange={(event) => setTeamId(event.target.value)}
          value={teamId}
        >
          <option value="">All teams</option>
          {teams.map((team) => (
            <option key={team.id} value={team.id}>
              {team.name}
            </option>
          ))}
        </select>
      </div>
      {query && results.isPending ? <Loader /> : null}
      {query && results.data?.length === 0 ? (
        <p className="text-muted-foreground p-8 text-center text-sm">
          No issues match “{query}”.
        </p>
      ) : null}
      {(query ? (results.data ?? []) : []).map((issue) => (
        <Link
          className="hover:bg-muted/50 grid gap-0.5 border-b px-4 py-2.5"
          href={{ pathname: `/${workspace.slug}/issue/${issue.identifier}` }}
          key={issue.id}
        >
          <span className="flex min-w-0 items-center gap-2 text-sm">
            <StateIcon category={issue.stateCategory} />
            <span className="text-muted-foreground w-16 shrink-0 font-mono text-xs">
              {issue.identifier}
            </span>
            <span className="truncate">{issue.title}</span>
            {issue.archivedAt ? (
              <span className="bg-muted px-1.5 text-[11px]">Archived</span>
            ) : null}
            {issue.inComments ? (
              <span
                className="text-muted-foreground ml-auto flex shrink-0 items-center gap-1 text-[11px]"
                title="Matches a comment"
              >
                <MessageSquareIcon className="size-3" /> In comments
              </span>
            ) : null}
          </span>
          {issue.snippet ? (
            <span className="pl-24">
              <Snippet text={issue.snippet} />
            </span>
          ) : null}
        </Link>
      ))}
    </div>
  );
}

export default function SearchPage() {
  return (
    <Suspense fallback={<Loader />}>
      <SearchResults />
    </Suspense>
  );
}
