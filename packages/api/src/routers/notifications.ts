import { z } from "zod";

import { assertIssueVisible, visibleTeamIds } from "../access";
import { protectedProcedure, requireWorkspaceMember } from "../index";
import {
  clearReadNotifications,
  getNotificationSettings,
  isSubscribed,
  listNotifications,
  markNotifications,
  setSubscribed,
  unreadCount,
  updateNotificationSettings,
} from "../services/notifications";

const workspaceId = z.string().min(1);

export const notificationsRouter = {
  /** The signed-in person's inbox in this workspace, newest first. */
  list: protectedProcedure
    .input(z.object({ workspaceId, unreadOnly: z.boolean().optional() }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      listNotifications(context.db, {
        ...input,
        userId: context.session.user.id,
        teamIds: visibleTeamIds(context.access),
      })
    ),

  unreadCount: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      unreadCount(context.db, {
        workspaceId: input.workspaceId,
        userId: context.session.user.id,
        teamIds: visibleTeamIds(context.access),
      })
    ),

  /** Marks the given notifications, or the whole inbox, read or unread. */
  mark: protectedProcedure
    .input(
      z.object({
        workspaceId,
        notificationIds: z.array(z.uuid()).max(500).optional(),
        read: z.boolean(),
      })
    )
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      markNotifications(context.db, {
        ...input,
        userId: context.session.user.id,
      })
    ),

  clearRead: protectedProcedure
    .input(z.object({ workspaceId }))
    .use(requireWorkspaceMember)
    .handler(({ context, input }) =>
      clearReadNotifications(context.db, {
        workspaceId: input.workspaceId,
        userId: context.session.user.id,
      })
    ),

  subscription: protectedProcedure
    .input(z.object({ workspaceId, issueId: z.uuid() }))
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      return isSubscribed(
        context.db,
        input.workspaceId,
        input.issueId,
        context.session.user.id
      );
    }),

  setSubscribed: protectedProcedure
    .input(
      z.object({ workspaceId, issueId: z.uuid(), subscribed: z.boolean() })
    )
    .use(requireWorkspaceMember)
    .handler(async ({ context, input }) => {
      await assertIssueVisible(
        context.db,
        context.access,
        input.workspaceId,
        input.issueId
      );
      return setSubscribed(context.db, {
        ...input,
        userId: context.session.user.id,
      });
    }),

  /** Email settings belong to the person, not a workspace. */
  settings: protectedProcedure.handler(({ context }) =>
    getNotificationSettings(context.db, context.session.user.id)
  ),

  updateSettings: protectedProcedure
    .input(z.object({ emailDigest: z.enum(["off", "hourly", "daily"]) }))
    .handler(({ context, input }) =>
      updateNotificationSettings(context.db, {
        ...input,
        userId: context.session.user.id,
      })
    ),
};
