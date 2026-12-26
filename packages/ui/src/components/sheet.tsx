"use client";

import { Dialog as SheetPrimitive } from "@base-ui/react/dialog";
import { cn } from "@track0/ui/lib/utils";

/** A panel that slides in from the left edge, such as the sidebar on a phone. */
function Sheet(props: SheetPrimitive.Root.Props) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />;
}

function SheetContent({
  className,
  children,
  ...props
}: SheetPrimitive.Popup.Props) {
  return (
    <SheetPrimitive.Portal>
      <SheetPrimitive.Backdrop
        className="data-open:fade-in-0 data-closed:fade-out-0 data-open:animate-in data-closed:animate-out fixed inset-0 z-50 bg-black/30 duration-150 supports-backdrop-filter:backdrop-blur-xs"
        data-slot="sheet-backdrop"
      />
      <SheetPrimitive.Popup
        className={cn(
          "bg-frame text-foreground ring-foreground/10 data-open:animate-in data-open:slide-in-from-left data-closed:animate-out data-closed:slide-out-to-left fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col shadow-lg ring-1 duration-200 outline-none motion-reduce:animate-none",
          className
        )}
        data-slot="sheet-content"
        {...props}
      >
        {children}
      </SheetPrimitive.Popup>
    </SheetPrimitive.Portal>
  );
}

function SheetTitle({ className, ...props }: SheetPrimitive.Title.Props) {
  return (
    <SheetPrimitive.Title
      className={cn("sr-only", className)}
      data-slot="sheet-title"
      {...props}
    />
  );
}

export { Sheet, SheetContent, SheetTitle };
