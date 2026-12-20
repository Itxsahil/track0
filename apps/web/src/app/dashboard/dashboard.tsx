"use client";

import { authClient } from "@/lib/auth-client";

// Placeholder until the Phase 1 UI: lists the workspaces you belong to.
export default function Dashboard() {
  const workspaces = authClient.useListOrganizations();

  if (workspaces.isPending) {
    return <p>Loading workspaces…</p>;
  }
  if (!workspaces.data?.length) {
    return <p>You aren't in any workspace yet.</p>;
  }
  return (
    <ul>
      {workspaces.data.map((workspace) => (
        <li key={workspace.id}>{workspace.name}</li>
      ))}
    </ul>
  );
}
