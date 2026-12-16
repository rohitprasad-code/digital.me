const ADMIN_TOKEN_KEY = "digitalme_admin_token";

/** Admin routes need x-admin-token when ADMIN_TOKEN is set on the server. */
export async function adminFetch(url: string, body?: unknown): Promise<Response> {
  const send = () =>
    fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-admin-token": localStorage.getItem(ADMIN_TOKEN_KEY) || "",
      },
      body: body ? JSON.stringify(body) : undefined,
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
