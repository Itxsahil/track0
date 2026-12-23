/**
 * Checks the attachment bucket the way the app uses it: a signed upload,
 * the stored file, a range read (video seeking), the CORS policy the
 * browser needs, and a delete. Run `bun run storage:check`; it prints
 * what works, and a hint for what doesn't, but never the keys.
 */
import { ENV } from "./env.server";
import { storageSettings } from "./storage";

const TEST_TYPE = "image/png";
// A 1×1 transparent PNG, so the test file is a real image.
const TEST_BODY = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg=="
  ),
  (character) => character.charCodeAt(0)
);
const RANGE_BYTES = 8;

let failures = 0;

function pass(message: string) {
  console.log(`  ✓ ${message}`);
}

function fail(message: string, hint: string) {
  failures += 1;
  console.log(`  ✗ ${message}\n    → ${hint}`);
}

const CORS_HINT =
  "Add the CORS policy from README.md (Images and videos) to the bucket, with your web app's address in AllowedOrigins.";

async function checkCors(url: string, origin: string) {
  const preflight = await fetch(url, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "PUT",
      "Access-Control-Request-Headers": "content-type",
    },
  });
  const allowedOrigin = preflight.headers.get("access-control-allow-origin");
  if (allowedOrigin === origin || allowedOrigin === "*") {
    pass(`the browser may upload from ${origin}`);
  } else {
    fail(
      `uploads from ${origin} would be blocked (preflight answered ${preflight.status})`,
      CORS_HINT
    );
  }
}

async function checkRangeRead(url: string, origin: string) {
  const ranged = await fetch(url, {
    headers: { Origin: origin, Range: `bytes=0-${RANGE_BYTES - 1}` },
  });
  const body = new Uint8Array(await ranged.arrayBuffer());
  if (ranged.status === 206 && body.length === RANGE_BYTES) {
    pass("range reads work, so videos can seek");
  } else {
    fail(
      `a range read answered ${ranged.status} with ${body.length} bytes`,
      "The store must answer Range requests with 206 Partial Content; R2 and RustFS do."
    );
  }
  const exposed = (ranged.headers.get("access-control-expose-headers") ?? "")
    .toLowerCase()
    .split(",")
    .map((header) => header.trim());
  if (exposed.includes("content-range")) {
    pass("the browser can see Content-Range");
  } else {
    fail("Content-Range isn't exposed to the browser", CORS_HINT);
  }
}

async function main() {
  if (!storageSettings) {
    console.log(
      "Attachments are off: set S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY in apps/server/.env (see README.md)."
    );
    failures += 1;
    return;
  }
  const { store } = storageSettings;
  const origin = ENV.CORS_ORIGIN;
  const key = `track0-storage-check/${crypto.randomUUID()}.png`;
  console.log(`Checking ${ENV.S3_BUCKET} at ${ENV.S3_ENDPOINT}…`);

  const put = await fetch(
    store.uploadUrl(key, { contentType: TEST_TYPE, expiresIn: 300 }),
    {
      method: "PUT",
      headers: { "Content-Type": TEST_TYPE },
      body: TEST_BODY,
    }
  );
  if (!put.ok) {
    fail(
      `a signed upload answered ${put.status}: ${(await put.text()).slice(0, 200)}`,
      "Check the endpoint, bucket name and keys, and that the API token can read and write this bucket."
    );
    return;
  }
  pass("signed uploads work");

  try {
    const stored = await store.stat(key);
    if (
      stored?.size === TEST_BODY.length &&
      stored.type.startsWith(TEST_TYPE)
    ) {
      pass("the file arrived with its size and type");
    } else {
      fail(
        `the stored file looks wrong (${JSON.stringify(stored)})`,
        "The store should keep the Content-Type the browser uploads with."
      );
    }
    const url = store.downloadUrl(key, { expiresIn: 300 });
    await checkRangeRead(url, origin);
    await checkCors(url, origin);
  } finally {
    await store.delete(key);
    if (await store.stat(key)) {
      fail(
        "the test file couldn't be deleted",
        "The API token needs write access, which includes deletes."
      );
    } else {
      pass("deletes work (the test file is gone)");
    }
  }
}

await main().catch((error: unknown) => {
  failures += 1;
  console.log(
    `  ✗ ${error instanceof Error ? error.message : String(error)}\n    → Check S3_ENDPOINT: for R2 it's https://<account id>.r2.cloudflarestorage.com.`
  );
});
console.log(failures === 0 ? "All good." : `${failures} problem(s) found.`);
process.exitCode = failures === 0 ? 0 : 1;
