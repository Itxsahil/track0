function withoutTrailingSlash(url: string) {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/**
 * The API server's base URL, without a trailing slash. On the server,
 * SERVER_URL wins when set, so the web app can reach the API over an
 * internal address.
 */
export function getServerUrl() {
  const processEnv = typeof process === "undefined" ? undefined : process.env;
  if (typeof window === "undefined" && processEnv?.SERVER_URL) {
    return withoutTrailingSlash(processEnv.SERVER_URL);
  }

  // Written out in full so Next.js inlines it into the browser bundle.
  const publicUrl = process.env.NEXT_PUBLIC_SERVER_URL;
  if (!publicUrl) {
    throw new Error("NEXT_PUBLIC_SERVER_URL is not set");
  }
  return withoutTrailingSlash(publicUrl);
}
