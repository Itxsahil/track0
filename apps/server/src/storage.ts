import type { StorageSettings } from "@track0/api/storage";
import { createS3Storage } from "@track0/api/storage";

import { ENV } from "./env.server";

const MEGABYTE = 1024 * 1024;
const DEFAULT_MAX_IMAGE_MB = 20;
const DEFAULT_MAX_VIDEO_MB = 200;

/**
 * Where attachments go, or undefined when the server has no bucket set
 * up. Read field by field: ENV hides sensitive values from spreading.
 */
export const storageSettings: StorageSettings | undefined =
  ENV.S3_ENDPOINT &&
  ENV.S3_BUCKET &&
  ENV.S3_ACCESS_KEY_ID &&
  ENV.S3_SECRET_ACCESS_KEY
    ? {
        store: createS3Storage({
          endpoint: ENV.S3_ENDPOINT,
          bucket: ENV.S3_BUCKET,
          region: ENV.S3_REGION || "auto",
          accessKeyId: ENV.S3_ACCESS_KEY_ID,
          secretAccessKey: ENV.S3_SECRET_ACCESS_KEY,
        }),
        maxImageBytes:
          (ENV.ATTACHMENT_MAX_IMAGE_MB ?? DEFAULT_MAX_IMAGE_MB) * MEGABYTE,
        maxVideoBytes:
          (ENV.ATTACHMENT_MAX_VIDEO_MB ?? DEFAULT_MAX_VIDEO_MB) * MEGABYTE,
      }
    : undefined;
