"use client";

import { Button } from "@track0/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@track0/ui/components/dropdown-menu";
import { ChevronDown, HeartIcon, LogOut, UserCogIcon } from "lucide-react";
import { useRouter } from "next/navigation";

import { Avatar } from "@/lib/issue-meta";
import { SPONSOR_URL } from "@/lib/sponsor";
import { useWorkspace } from "@/lib/workspace";
import { useSignOut } from "@/lib/zero";

/** The signed-in person's menu, at the right of the top bar. */
export function AccountMenu() {
  const { me, members, workspace } = useWorkspace();
  const signOut = useSignOut();
  const router = useRouter();
  // Owners and admins are the ones who can decide to sponsor.
  const [role = ""] = (
    members.find((entry) => entry.id === me.id)?.role ?? ""
  ).split(",");
  const canSponsor = role === "owner" || role === "admin";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="Account menu"
            className="gap-1.5 px-1 pr-1.5"
            size="sm"
            variant="ghost"
          />
        }
      >
        <Avatar className="size-7 text-[11px]" name={me.name} />
        <ChevronDown className="text-muted-foreground size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="truncate">{me.name}</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => router.push(`/${workspace.slug}/settings/account`)}
        >
          <UserCogIcon />
          Account settings
        </DropdownMenuItem>
        {canSponsor ? (
          <DropdownMenuItem
            onClick={() => window.open(SPONSOR_URL, "_blank", "noopener")}
          >
            <HeartIcon />
            Sponsor track0
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={signOut} variant="destructive">
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
