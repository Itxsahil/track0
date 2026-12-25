import { cn } from "@track0/ui/lib/utils";
import Image from "next/image";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { resolveMediaSource } from "@/lib/attachments";
import { isVideoSource } from "@/lib/rich-text";

/**
 * How rendered Markdown looks, shared with the rich-text editor so text
 * reads the same while editing as after saving.
 */
export const PROSE_CLASSES = cn(
  "grid gap-2 text-sm leading-relaxed break-words",
  "[&_a]:text-primary [&_blockquote]:text-muted-foreground [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3",
  "[&_code]:bg-muted [&_pre]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.85em] [&_pre]:overflow-x-auto [&_pre]:p-3 [&_pre_code]:bg-transparent [&_pre_code]:p-0",
  "[&_h1]:text-base [&_h1]:font-semibold [&_h2]:text-sm [&_h2]:font-semibold [&_h3]:font-medium",
  "[&_li>input]:mr-1.5 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5",
  // Checklists show their boxes, not bullets as well.
  "[&_ul.contains-task-list]:list-none [&_ul.contains-task-list]:pl-0",
  // Images and videos fit the column and stay a readable height.
  "[&_img]:my-1 [&_img]:block [&_img]:max-h-[28rem] [&_img]:max-w-full [&_img]:rounded-md [&_img]:border [&_video]:my-1 [&_video]:block [&_video]:max-h-[28rem] [&_video]:max-w-full [&_video]:rounded-md [&_video]:border [&_video]:bg-black",
  "[&_table]:text-xs [&_td]:border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:px-2 [&_th]:py-1"
);

/**
 * Renders issue descriptions and comments. react-markdown ignores raw
 * HTML by default, so text from other users can't inject markup.
 */
export function Markdown({
  children,
  className,
}: {
  children: string;
  className?: string;
}) {
  return (
    <div className={cn(PROSE_CLASSES, className)}>
      <ReactMarkdown
        components={{
          // Links from issue text open in a new tab without access back.
          a: ({ node: _node, ...props }) => (
            <a {...props} rel="noopener noreferrer nofollow" target="_blank" />
          ),
          // A Markdown image linking to a video file plays as a video;
          // attachments load from the API server.
          img: ({ node: _node, src, alt, title }) => {
            const source = resolveMediaSource(String(src ?? ""));
            if (isVideoSource(source)) {
              return (
                // biome-ignore lint/a11y/useMediaCaption: uploaded videos come without caption files, so there is no track to point at.
                <video
                  aria-label={alt || undefined}
                  controls
                  playsInline
                  preload="metadata"
                  src={source}
                  title={title}
                />
              );
            }
            return (
              <a href={source} rel="noopener noreferrer" target="_blank">
                {/* Pictures in Markdown carry no size, so this is Next's
                    pattern for an image of unknown size: no size given, and
                    CSS keeps its own proportions within the column. As with
                    avatars, it loads straight from where it lives. */}
                <Image
                  alt={alt ?? ""}
                  className="h-auto w-auto"
                  height={0}
                  sizes="(max-width: 768px) 100vw, 768px"
                  src={source}
                  title={title}
                  unoptimized
                  width={0}
                />
              </a>
            );
          },
        }}
        remarkPlugins={[remarkGfm]}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}
