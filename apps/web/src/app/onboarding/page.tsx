"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { cn } from "@track0/ui/lib/utils";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { browserTimeZone } from "@/lib/cycle-plan";
import { useMyWorkspaces } from "@/lib/workspace";
import { finalSlug, toSlug, typedSlug } from "@/lib/workspace-slug";
import { useSignOut } from "@/lib/zero";
import { client, orpc } from "@/utils/orpc";

const NON_KEY_CHARACTERS = /[^A-Z0-9]/gu;
const TEAM_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,6}$/u;
const WHITESPACE = /\s+/u;

/** "Platform Engineering" → "PE", "Design" → "DES". */
function toTeamKey(name: string) {
  const words = name.trim().toUpperCase().split(WHITESPACE).filter(Boolean);
  const key =
    words.length > 1
      ? words.map((word) => word[0]).join("")
      : (words[0] ?? "").slice(0, 3);
  return key.replace(NON_KEY_CHARACTERS, "").slice(0, 7);
}

/**
 * Workspaces that approved this person's email domain (Settings →
 * Security), which they can join without an invitation.
 */
function JoinableWorkspaces({ enabled }: { enabled: boolean }) {
  const joinable = useQuery({
    ...orpc.workspaces.joinable.queryOptions(),
    enabled,
  });
  const join = useMutation({
    mutationFn: (workspaceId: string) =>
      client.workspaces.join({ workspaceId }),
    // A full page load, so the new workspace's data starts fresh.
    onSuccess: (joined) => window.location.assign(`/${joined.slug}`),
    onError: (error) => toast.error(error.message),
  });
  if (!joinable.data?.length) {
    return null;
  }
  return (
    <section className="bg-card ring-foreground/10 grid w-full max-w-sm gap-3 rounded-xl p-6 ring-1">
      <div>
        <h2 className="text-base font-medium">Join your team</h2>
        <p className="text-muted-foreground text-xs">
          These workspaces let anyone with your email's domain join.
        </p>
      </div>
      <ul className="grid gap-2">
        {joinable.data.map((workspace) => (
          <li className="flex items-center gap-3" key={workspace.id}>
            <span className="bg-brand flex size-8 shrink-0 items-center justify-center rounded-md text-sm font-semibold text-white">
              {workspace.name.slice(0, 1).toUpperCase()}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm font-medium">
              {workspace.name}
            </span>
            <Button
              disabled={join.isPending}
              onClick={() => join.mutate(workspace.id)}
              size="sm"
            >
              Join
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

type SlugState = "idle" | "checking" | "available" | "taken";

/**
 * What the server's answer says about a URL. A failed check says nothing
 * either way ("idle"): Create still asks the server.
 */
function slugStateOf(error: { code?: string } | null): SlugState {
  if (!error) {
    return "available";
  }
  return error.code === "ORGANIZATION_SLUG_ALREADY_TAKEN" ? "taken" : "idle";
}

/** How long typing pauses before the URL is checked. */
const SLUG_CHECK_DELAY_MS = 350;

/**
 * Whether a workspace URL is free, checked as it's typed (as Linear does),
 * so a taken one is said before Create rather than after. Names can
 * repeat; URLs can't.
 */
function useSlugAvailability(slug: string) {
  const [answer, setAnswer] = useState<{ slug: string; state: SlugState }>({
    slug: "",
    state: "idle",
  });
  useEffect(() => {
    if (!slug) {
      return;
    }
    let active = true;
    const timer = setTimeout(async () => {
      const { error } = await authClient.organization.checkSlug({ slug });
      if (active) {
        setAnswer({ slug, state: slugStateOf(error) });
      }
    }, SLUG_CHECK_DELAY_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [slug]);
  // Someone may take it between the check and Create.
  const markTaken = (taken: string) =>
    setAnswer({ slug: taken, state: "taken" });
  if (!slug) {
    return { state: "idle" as const, markTaken };
  }
  return {
    state: answer.slug === slug ? answer.state : ("checking" as const),
    markTaken,
  };
}

export default function OnboardingPage() {
  const router = useRouter();
  const session = authClient.useSession();
  const [workspaceName, setWorkspaceName] = useState("");
  // The URL field as typed; `slug` is the URL itself, without a dash at the end.
  const [slugInput, setSlugInput] = useState("");
  const slug = finalSlug(slugInput);
  const [slugEdited, setSlugEdited] = useState(false);
  // Blank: people name their own first team (no guessing "Engineering").
  const [teamName, setTeamName] = useState("");
  const [teamKey, setTeamKey] = useState("");
  const [keyEdited, setKeyEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const slugCheck = useSlugAvailability(slug);
  const slugTaken = slugCheck.state === "taken";
  // People who already have a workspace can go back to it.
  const hasWorkspaces = (useMyWorkspaces().data?.length ?? 0) > 0;
  const signOut = useSignOut();
  // "localhost:3001/", as Linear shows "linear.app/" (only known in the browser).
  const [host, setHost] = useState("");
  useEffect(() => setHost(window.location.host), []);

  useEffect(() => {
    if (!(session.isPending || session.data)) {
      router.replace("/login?next=/onboarding");
    }
  }, [router, session.isPending, session.data]);

  const keyValid = TEAM_KEY_PATTERN.test(teamKey);
  const canSubmit =
    workspaceName.trim() &&
    slug &&
    !slugTaken &&
    slugCheck.state !== "checking" &&
    teamName.trim() &&
    keyValid &&
    !saving;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSubmit) {
      return;
    }
    setSaving(true);
    const created = await authClient.organization.create({
      name: workspaceName.trim(),
      slug,
    });
    if (created.error?.code === "ORGANIZATION_ALREADY_EXISTS") {
      // Taken since the check: say so under the URL, not in a toast.
      slugCheck.markTaken(slug);
      setSaving(false);
      return;
    }
    if (created.error || !created.data) {
      toast.error(created.error?.message ?? "Couldn't create the workspace");
      setSaving(false);
      return;
    }
    try {
      await client.teams.create({
        workspaceId: created.data.id,
        name: teamName.trim(),
        key: teamKey,
        // Cycles follow the creator's clock until someone changes it.
        timeZone: browserTimeZone(),
      });
      router.push(`/${slug}/team/${teamKey}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 p-4">
      <JoinableWorkspaces enabled={Boolean(session.data)} />
      <form
        className="bg-card ring-foreground/10 grid w-full max-w-sm gap-5 rounded-xl p-6 ring-1"
        onSubmit={submit}
      >
        <div>
          <h1 className="text-base font-medium">Create your workspace</h1>
          <p className="text-muted-foreground text-xs">
            A workspace holds your teams and their issues.
          </p>
        </div>

        <div className="grid gap-1.5">
          <Label htmlFor="workspace-name">Workspace name</Label>
          <Input
            autoFocus
            id="workspace-name"
            onChange={(event) => {
              setWorkspaceName(event.target.value);
              if (!slugEdited) {
                setSlugInput(toSlug(event.target.value));
              }
            }}
            placeholder="Acme"
            value={workspaceName}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="workspace-slug">URL</Label>
          <div
            className={cn(
              "border-input focus-within:border-ring focus-within:ring-ring/50 flex items-center overflow-hidden rounded-md border text-sm focus-within:ring-3",
              slugTaken &&
                "border-destructive focus-within:border-destructive focus-within:ring-destructive/20"
            )}
          >
            <span className="text-muted-foreground bg-muted/50 border-input shrink-0 border-r px-2.5 py-1.5">
              {host}/
            </span>
            <input
              aria-describedby={slugTaken ? "workspace-slug-taken" : undefined}
              aria-invalid={slugTaken}
              className="min-w-0 flex-1 bg-transparent px-2.5 py-1.5 outline-none"
              id="workspace-slug"
              onChange={(event) => {
                setSlugEdited(true);
                setSlugInput(typedSlug(event.target.value));
              }}
              placeholder="acme"
              value={slugInput}
            />
          </div>
          {slugTaken ? (
            <p
              className="text-destructive text-xs"
              id="workspace-slug-taken"
              role="alert"
            >
              This workspace URL is already taken. Workspace names can repeat;
              URLs can't.
            </p>
          ) : null}
        </div>

        <div className="grid grid-cols-[1fr_6rem] gap-2">
          <div className="grid gap-1.5">
            <Label htmlFor="team-name">First team</Label>
            <Input
              id="team-name"
              onChange={(event) => {
                setTeamName(event.target.value);
                if (!keyEdited) {
                  setTeamKey(toTeamKey(event.target.value));
                }
              }}
              placeholder="Team name"
              value={teamName}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="team-key">Key</Label>
            <Input
              aria-describedby="team-key-help"
              aria-invalid={teamKey !== "" && !keyValid}
              id="team-key"
              onChange={(event) => {
                setKeyEdited(true);
                setTeamKey(event.target.value.toUpperCase().slice(0, 7));
              }}
              placeholder="KEY"
              value={teamKey}
            />
          </div>
        </div>
        <p className="text-muted-foreground -mt-3 text-xs" id="team-key-help">
          Issues get IDs like {keyValid ? teamKey : "KEY"}-1. The key is 2–7
          letters or digits.
        </p>

        <div className="flex gap-2">
          {hasWorkspaces ? (
            <Button
              className="flex-1"
              onClick={() => router.push("/")}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
          ) : null}
          <Button className="flex-1" disabled={!canSubmit} type="submit">
            {saving ? "Creating…" : "Create workspace"}
          </Button>
        </div>
      </form>
      {session.data ? (
        // As Linear does: which account this is, and a way out of it.
        <div className="text-muted-foreground grid justify-items-center gap-1 text-xs">
          <span>
            Using{" "}
            <span className="text-foreground">{session.data.user.email}</span>
          </span>
          <Button
            className="text-muted-foreground h-auto p-0 text-xs"
            onClick={signOut}
            variant="link"
          >
            Use a different email
          </Button>
        </div>
      ) : null}
    </main>
  );
}
