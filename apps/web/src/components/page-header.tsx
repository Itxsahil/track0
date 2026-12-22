"use client";

import { AccountMenu } from "@/components/account-menu";
import { ModeToggle } from "@/components/mode-toggle";

/** A page's top bar: its title on the left, its actions and your menu on the right. */
export function PageHeader({
  title,
  children,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="bg-background/95 supports-backdrop-filter:bg-background/80 sticky top-0 z-10 flex min-h-14 flex-wrap items-center gap-2 border-b px-4 py-2 backdrop-blur md:px-6">
      <h1 className="text-sm font-medium">{title}</h1>
      <div className="ml-auto flex flex-wrap items-center gap-1.5">
        {children}
        <span aria-hidden className="bg-border mx-1 h-5 w-px" />
        <ModeToggle />
        <AccountMenu />
      </div>
    </header>
  );
}
