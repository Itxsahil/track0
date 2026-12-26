/** A labelled row of an issue's properties sidebar. */
export function Property({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-8 grid-cols-[6rem_1fr] items-center gap-2 text-sm">
      <span className="text-muted-foreground truncate" title={label}>
        {label}
      </span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
