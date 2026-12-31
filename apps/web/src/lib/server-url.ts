function withoutTrailingSlash(url: string) {
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/**
 * The API server's base URL, without a trailing slash.
 *
 * - On the server, SERVER_URL wins when set, so the web app can reach the
 *   API over an internal address (http://server:3000 in Docker).
 * - In the browser, NEXT_PUBLIC_SERVER_URL; when it's empty, the API is on
 *   this page's own address, behind the same proxy as the web app.
 */
export function getServerUrl() {
  const processEnv = typeof process === "undefined" ? undefined : process.env;
  if (typeof window === "undefined" && processEnv?.SERVER_URL) {
    return withoutTrailingSlash(processEnv.SERVER_URL);
  }

  // Written out in full so Next.js inlines it into the browser bundle.
  const publicUrl = process.env.NEXT_PUBLIC_SERVER_URL;
  if (publicUrl) {
    return withoutTrailingSlash(publicUrl);
  }
  if (typeof window !== "undefined") {
    return window.location.origin;
  }
  // Building, or rendering without SERVER_URL: nothing calls the API then,
  // but modules still build their URLs from this.
  return "http://localhost:3000";
}
