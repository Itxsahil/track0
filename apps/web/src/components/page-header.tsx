"use client";

import { useLayoutEffect, useRef } from "react";

import { AccountMenu } from "@/components/account-menu";
import { ModeToggle } from "@/components/mode-toggle";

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
