import { Avatar } from "@/lib/issue-meta";

/** Someone's picture, name and a line under it (their email, say), for lists. */
export function PersonSummary({
  name,
  image,
  detail,
  isMe = false,
}: {
  name: string;
  image?: string | null;
  detail?: string;
  isMe?: boolean;
}) {
  return (
    <>
      <Avatar className="size-8 text-xs" image={image} name={name} />
      <div className="min-w-0 flex-1 text-left">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <span className="truncate">{name}</span>
          {isMe ? (
            <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[11px] leading-none">
              You
            </span>
          ) : null}
        </div>
        {detail ? (
          <div className="text-muted-foreground truncate text-xs">{detail}</div>
        ) : null}
      </div>
    </>
  );
}
