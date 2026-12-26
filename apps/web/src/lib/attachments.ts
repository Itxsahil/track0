import { useQuery } from "@tanstack/react-query";

import { getServerUrl } from "@/lib/server-url";
import { client, orpc } from "@/utils/orpc";

const ATTACHMENT_PATH = "/api/attachments/";

/**
 * Where the browser loads an image or video from. Attachments are stored
 * as /api/attachments/… paths, which the API server answers; other links
 * are used as written.
 */
export function resolveMediaSource(src: string): string {
  return src.startsWith(ATTACHMENT_PATH) ? `${getServerUrl()}${src}` : src;
}

export const ACCEPTED_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "video/mp4",
  "video/webm",
  "video/quicktime",
];

/** Whether this server takes uploads, and its size limits. */
export function useAttachmentLimits() {
  return useQuery({
    ...orpc.attachments.limits.queryOptions(),
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/** The reason a file can't be attached, or null if it can. */
export function fileProblem(
  file: File,
  limits: { maxImageBytes: number; maxVideoBytes: number }
): string | null {
  if (!ACCEPTED_TYPES.includes(file.type)) {
    return `${file.name}: only images (PNG, JPEG, GIF, WebP, AVIF) and videos (MP4, WebM, MOV) can be attached.`;
  }
  const video = file.type.startsWith("video/");
  const limit = video ? limits.maxVideoBytes : limits.maxImageBytes;
  if (file.size > limit) {
    const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
    return `${file.name} is ${mb(file.size)} MB; the limit for ${video ? "videos" : "images"} is ${mb(limit)} MB.`;
  }
  return null;
}

/** PUTs the file to the signed URL, reporting progress from 0 to 1. */
function putFile(url: string, file: File, onProgress: (done: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.setRequestHeader("Content-Type", file.type);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress(event.loaded / event.total);
      }
    });
    request.addEventListener("load", () => {
      if (request.status >= 200 && request.status < 300) {
        resolve();
      } else {
        reject(new Error(`Upload failed (${request.status})`));
      }
    });
    request.addEventListener("error", () =>
      reject(new Error("Upload failed: the storage couldn't be reached"))
    );
    request.send(file);
  });
}

/**
 * Uploads a file straight to storage and returns the path to link it by,
 * and whether it's an image or a video.
 */
export async function uploadAttachment(
  workspaceId: string,
  file: File,
  onProgress: (done: number) => void
) {
  const started = await client.attachments.createUpload({
    workspaceId,
    filename: file.name,
    contentType: file.type,
    size: file.size,
  });
  await putFile(started.uploadUrl, file, onProgress);
  await client.attachments.complete({
    workspaceId,
    attachmentId: started.id,
  });
  return started;
}
