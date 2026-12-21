export function PageHeader({
  title,
  children,
}: {
  title: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <header className="bg-background sticky top-0 z-10 flex h-11 items-center gap-2 border-b px-4">
      <h1 className="text-sm font-medium">{title}</h1>
      <div className="ml-auto flex items-center gap-1">{children}</div>
    </header>
  );
}
