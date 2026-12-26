"use client";

import { Button } from "@track0/ui/components/button";
import { MenuIcon } from "lucide-react";

import { openNav } from "@/lib/viewport";

/** Opens the sidebar on a phone, where it's hidden; tablets show its icon strip instead. */
export function NavTrigger() {
  return (
    <Button
      aria-label="Open navigation"
      className="-ml-1.5 md:hidden"
      onClick={openNav}
      size="icon-sm"
      title="Open navigation"
      variant="ghost"
    >
      <MenuIcon />
    </Button>
  );
}
