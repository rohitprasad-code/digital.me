import type { Viewer } from "@/memory/visibility";

const ADMIN_TOKEN_KEY = "digitalme_admin_token";
const VIEWER_KEY = "digitalme_viewer_key";

/** Opens the sign-in dialog; resolves to false when it is closed without signing in. */
type AskToSignIn = () => Promise<boolean>;
let askToSignIn: AskToSignIn | null = null;
let asking: Promise<boolean> | null = null;

/** The page's sign-in dialog registers itself here. */
export function registerSignIn(ask: AskToSignIn): () => void {
  askToSignIn = ask;
  return () => {
    if (askToSignIn === ask) askToSignIn = null;
  };
}

/** Requests refused at the same time share one dialog. */
export function requestSignIn(): Promise<boolean> {
  asking ??= (askToSignIn?.() ?? Promise.resolve(false)).finally(() => (asking = null));
  return asking;
}

export interface ViewerInfo {
  viewer: Viewer;
  /** The server has an owner token, so signing in is possible. */
  ownerLogin: boolean;
}

export async function fetchViewer(headers: Record<string, string> = viewerHeaders()): Promise<ViewerInfo> {
  const res = await fetch("/api/viewer", { headers });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Keeps the token only if the server accepts it. */
export async function signIn(token: string): Promise<boolean> {
  const { viewer } = await fetchViewer({ "x-admin-token": token });
  if (viewer !== "owner") return false;
  localStorage.setItem(ADMIN_TOKEN_KEY, token);
  return true;
}

export function signOut() {
  localStorage.removeItem(ADMIN_TOKEN_KEY);
}

/**
 * Admin routes need x-admin-token when ADMIN_TOKEN is set on the server.
 * On a 403 it asks the owner to sign in and retries once.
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
  const res = await send();
  if (res.status === 403 && (await requestSignIn())) return send();
  return res;
}

/** The JSON body of an admin request, or an error with the server's own message. */
export async function adminJson<T>(url: string, init?: Parameters<typeof adminRequest>[1]): Promise<T> {
  const res = await adminRequest(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(res.status === 403 ? "Sign in as the owner to see this." : body.error || `HTTP ${res.status}`);
  return body as T;
}

export const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Credentials that decide what memory a request may see: the admin token
 * (owner) and a recruiter key. A link with ?key=… stores the key once.
 * Without either, the server treats the visitor as public. `as` asks to be
 * treated as less than that, to check what others are told.
 */
export function viewerHeaders(as?: Viewer): Record<string, string> {
  if (typeof window === "undefined") return {};
  const fromUrl = new URLSearchParams(window.location.search).get("key");
  if (fromUrl) localStorage.setItem(VIEWER_KEY, fromUrl);
  const headers: Record<string, string> = {};
  const admin = localStorage.getItem(ADMIN_TOKEN_KEY);
  const key = localStorage.getItem(VIEWER_KEY);
  if (admin) headers["x-admin-token"] = admin;
  if (key) headers["x-viewer-key"] = key;
  if (as) headers["x-viewer"] = as;
  return headers;
}
