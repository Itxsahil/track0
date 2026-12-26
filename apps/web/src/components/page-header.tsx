"use client";

import { cn } from "@track0/ui/lib/utils";
import { useLayoutEffect, useRef } from "react";

import { AccountMenu } from "@/components/account-menu";
import { ModeToggle } from "@/components/mode-toggle";
import { NavTrigger } from "@/components/nav-trigger";

/**
 * Keeps --page-header-height on the page (the header's parent) equal to
 * the header's height, which grows when its actions wrap onto a second
 * line, so sticky rows below it (list group headers) sit right under it.
 */
function usePageHeaderHeight() {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = ref.current;
    const page = header?.parentElement;
    if (!(header && page)) {
      return;
    }
    const observer = new ResizeObserver(() => {
      page.style.setProperty(
        "--page-header-height",
        `${header.getBoundingClientRect().height}px`
      );
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
  return ref;
}

/** A page's top bar: its title on the left, its actions and your menu on the right. */
export function PageHeader({
  title,
  children,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
}) {
  const ref = usePageHeaderHeight();
  return (
    <header
      className="bg-background/95 supports-backdrop-filter:bg-background/80 sticky top-0 z-20 flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 backdrop-blur md:px-6"
      ref={ref}
    >
      <NavTrigger />
      <h1 className="min-w-0 flex-1 text-sm font-medium sm:flex-none">
        {title}
      </h1>
      {/* On a phone the page's actions take their own row under the title. */}
      {children ? (
        <div className="order-last flex w-full flex-wrap items-center gap-1.5 sm:order-none sm:ml-auto sm:w-auto">
          {children}
        </div>
      ) : null}
      <div
        className={cn(
          "ml-auto flex items-center gap-1.5",
          children ? "sm:ml-0" : ""
        )}
      >
        {children ? (
          <span
            aria-hidden
            className="bg-border mx-1 hidden h-5 w-px sm:block"
          />
        ) : null}
        <ModeToggle />
        <AccountMenu />
      </div>
    </header>
  );
}
