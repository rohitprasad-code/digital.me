const ADMIN_TOKEN_KEY = "digitalme_admin_token";

/**
 * Admin routes need x-admin-token when ADMIN_TOKEN is set on the server.
 * On a 403 it asks for the token once and retries.
 */
export async function adminRequest(
  url: string,
  init: { method?: string; json?: unknown; form?: FormData } = {},
): Promise<Response> {
  const send = () =>
    fetch(url, {
      method: init.method ?? (init.json !== undefined || init.form ? "POST" : "GET"),
      headers: {
        ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}),
        "x-admin-token": localStorage.getItem(ADMIN_TOKEN_KEY) || "",
      },
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
    });
  let res = await send();
  if (res.status === 403) {
    const token = window.prompt("Admin token (ADMIN_TOKEN) required:");
    if (token) {
      localStorage.setItem(ADMIN_TOKEN_KEY, token);
      res = await send();
    }
  }
  return res;
}

/** POST with a JSON body (kept for the older review panels). */
export function adminFetch(url: string, body?: unknown): Promise<Response> {
  return adminRequest(url, { method: "POST", json: body ?? {} });
}

const VIEWER_KEY = "digitalme_viewer_key";

/**
 * Credentials that decide what memory a request may see: the admin token
 * (owner) and a recruiter key. A link with ?key=… stores the key once.
 * Without either, the server treats the visitor as public.
 */
export function viewerHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const fromUrl = new URLSearchParams(window.location.search).get("key");
  if (fromUrl) localStorage.setItem(VIEWER_KEY, fromUrl);
  const headers: Record<string, string> = {};
  const admin = localStorage.getItem(ADMIN_TOKEN_KEY);
  const key = localStorage.getItem(VIEWER_KEY);
  if (admin) headers["x-admin-token"] = admin;
  if (key) headers["x-viewer-key"] = key;
  return headers;
}
