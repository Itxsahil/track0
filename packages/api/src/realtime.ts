/**
 * Change notifications pushed to open tabs in a workspace. They carry ids,
 * not data: clients refetch what they show, so permissions and formatting
 * stay in one place (the API). Each tab only gets events about things its
 * person can see (see realtime-audience.ts).
 */
export interface RealtimeEvent {
  action: "created" | "updated" | "deleted";
  /**
   * Who made the change (for notifications and "edited by" hints), or null
   * for changes track0 makes itself, such as a cycle rollover.
   */
  actorId: string | null;
  entity:
    | "issue"
    | "comment"
    | "label"
    | "team"
    | "cycle"
    | "project"
    | "notification"
    | "view"
    | "member"
    | "field";
  id: string;
  /** The issue a comment belongs to. */
  issueId?: string;
  /**
   * Routing hint, never sent to clients: only these people get the event
   * (an inbox, say).
   */
  recipientIds?: string[];
  /**
   * Routing hint, never sent to clients: the entity's team, or null for a
   * workspace-wide one. Needed for things that are gone (deleted), since
   * the server otherwise looks the team up itself.
   */
  teamId?: string | null;
}

export type Publish = (workspaceId: string, event: RealtimeEvent) => void;

export const noopPublish: Publish = () => undefined;
