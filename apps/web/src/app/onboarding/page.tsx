"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { Button } from "@track0/ui/components/button";
import { Input } from "@track0/ui/components/input";
import { Label } from "@track0/ui/components/label";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";

import { authClient } from "@/lib/auth-client";
import { client, orpc } from "@/utils/orpc";

const NON_SLUG_CHARACTERS = /[^a-z0-9]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;
const NON_KEY_CHARACTERS = /[^A-Z0-9]/gu;
const TEAM_KEY_PATTERN = /^[A-Z][A-Z0-9]{1,6}$/u;
const WHITESPACE = /\s+/u;

function toSlug(name: string) {
  return name
    .toLowerCase()
    .replace(NON_SLUG_CHARACTERS, "-")
    .replace(EDGE_DASHES, "")
    .slice(0, 40);
}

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

export default function OnboardingPage() {
  const router = useRouter();
  const session = authClient.useSession();
  const [workspaceName, setWorkspaceName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  // Blank: people name their own first team (no guessing "Engineering").
  const [teamName, setTeamName] = useState("");
  const [teamKey, setTeamKey] = useState("");
  const [keyEdited, setKeyEdited] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!(session.isPending || session.data)) {
      router.replace("/login?next=/onboarding");
    }
  }, [router, session.isPending, session.data]);

  const keyValid = TEAM_KEY_PATTERN.test(teamKey);
  const canSubmit =
    workspaceName.trim() && slug && teamName.trim() && keyValid && !saving;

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
      });
      router.push(`/${slug}/team/${teamKey}`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      setSaving(false);
    }
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-4 p-4">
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
                setSlug(toSlug(event.target.value));
              }
            }}
            placeholder="Acme"
            value={workspaceName}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="workspace-slug">URL</Label>
          <div className="flex items-center gap-1 text-xs">
            <span className="text-muted-foreground">/</span>
            <Input
              id="workspace-slug"
              onChange={(event) => {
                setSlugEdited(true);
                setSlug(toSlug(event.target.value));
              }}
              placeholder="acme"
              value={slug}
            />
          </div>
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

        <Button disabled={!canSubmit} type="submit">
          {saving ? "Creating…" : "Create workspace"}
        </Button>
      </form>
    </main>
  );
}
