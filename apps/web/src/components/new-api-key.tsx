"use client";

import { Button } from "@track0/ui/components/button";
import { CopyIcon } from "lucide-react";
import { toast } from "sonner";

const DEFAULT_NOTE =
  "Copy this key now. track0 keeps only a hash of it, so it can't show it again.";

/**
 * Shows a secret with a copy button: a freshly created API key (the only
 * time it can be seen) or a webhook's signing secret.
 */
export function NewApiKey({
  note = DEFAULT_NOTE,
  secret,
}: {
  note?: string;
  secret: string;
}) {
  return (
    <div className="grid gap-2 rounded-lg border border-green-600/40 bg-green-600/5 p-3">
      <p className="text-xs">{note}</p>
      <div className="flex items-center gap-2">
        <code className="bg-muted min-w-0 flex-1 truncate px-2 py-1 text-xs">
          {secret}
        </code>
        <Button
          onClick={async () => {
            await navigator.clipboard.writeText(secret);
            toast.success("Copied");
          }}
          size="sm"
          variant="outline"
        >
          <CopyIcon />
          Copy
        </Button>
      </div>
    </div>
  );
}
