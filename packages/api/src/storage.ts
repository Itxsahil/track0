import { S3Client } from "bun";

/**
 * Where attachments' files live. track0 never streams files itself: it
 * signs short-lived URLs, and browsers upload to and download from the
 * storage directly (range requests included, so videos can seek).
 */
export interface AttachmentStorage {
  /** Removes a file; missing files are fine. */
  delete: (key: string) => Promise<void>;
  /**
   * A URL the browser can GET the file from for a while. It serves the
   * Content-Type stored at upload, inline, and answers range requests.
   */
  downloadUrl: (key: string, options: { expiresIn: number }) => string;
  /** The stored file's size and type, or null if nothing is there. */
  stat: (key: string) => Promise<{ size: number; type: string } | null>;
  /** A URL the browser can PUT the file to for a while. */
  uploadUrl: (
    key: string,
    options: { contentType: string; expiresIn: number }
  ) => string;
}

export interface StorageSettings {
  maxImageBytes: number;
  maxVideoBytes: number;
  store: AttachmentStorage;
}

export interface S3Config {
  accessKeyId: string;
  bucket: string;
  endpoint: string;
  region?: string;
  secretAccessKey: string;
}

/**
 * Cloudflare R2 (region "auto"), or any other S3 API: AWS S3, or a
 * self-hosted store such as RustFS. Uses Bun's built-in S3 client to sign
 * requests, with path-style URLs (endpoint/bucket/key), which R2 accepts.
 */
export function createS3Storage(config: S3Config): AttachmentStorage {
  const client = new S3Client({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    bucket: config.bucket,
    endpoint: config.endpoint,
    region: config.region ?? "auto",
  });
  return {
    // The browser's own Content-Type header sets the stored type (the
    // upload is checked against it afterwards); passing it here would only
    // add a response-content-type parameter, meant for downloads.
    uploadUrl: (key, { expiresIn }) =>
      client.presign(key, { method: "PUT", expiresIn }),
    // Only the address is signed: no response-* overrides, which not every
    // S3-compatible store honours. The type was set when the file went up.
    downloadUrl: (key, { expiresIn }) =>
      client.presign(key, { method: "GET", expiresIn }),
    stat: async (key) => {
      const file = client.file(key);
      if (!(await file.exists())) {
        return null;
      }
      const stats = await file.stat();
      return { size: stats.size, type: stats.type };
    },
    delete: async (key) => {
      await client.file(key).delete();
    },
  };
}
