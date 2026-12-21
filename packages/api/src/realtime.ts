/**
 * Change notifications pushed to every open tab in a workspace. They carry
 * ids, not data: clients refetch what they show, so permissions and
 * formatting stay in one place (the API).
 */
export interface RealtimeEvent {
  action: "created" | "updated" | "deleted";
  /** Who made the change (for notifications and "edited by" hints). */
  actorId: string;
  entity: "issue" | "comment" | "label" | "team";
  id: string;
  /** The issue a comment belongs to. */
  issueId?: string;
}

export type Publish = (workspaceId: string, event: RealtimeEvent) => void;

export const noopPublish: Publish = () => undefined;
