import { roles } from "@track0/auth/roles";
import { organizationClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import { getServerUrl } from "@/lib/server-url";

export const authClient = createAuthClient({
  baseURL: new URL("/api/auth", getServerUrl()).toString(),
  // Workspaces: create, switch, invite and manage members.
  plugins: [organizationClient({ roles })],
});
