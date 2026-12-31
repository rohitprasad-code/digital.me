import type { NextRequest } from "next/server";
import { isAdminRequest, sameSecret } from "./admin_auth";
import type { Viewer } from "../memory/visibility";

const ORDER: Viewer[] = ["public", "recruiter", "owner"];

/**
 * Who is asking, from credentials only:
 *   owner      the admin token (x-admin-token, as for admin routes)
 *   recruiter  RECRUITER_KEY, sent as x-viewer-key (a key you hand out)
 *   public     everyone else
 * The chat's mode picker and the router's persona guess never raise this.
 * A request may ask to be treated as less (x-viewer: public), never as more,
 * so the owner can check what visitors see.
 */
export function viewerOf(req: NextRequest): Viewer {
  let viewer: Viewer = "public";
  if (isAdminRequest(req)) viewer = "owner";
  else {
    const key = process.env.RECRUITER_KEY;
    const sent = req.headers.get("x-viewer-key");
    if (key && sent && sameSecret(sent, key)) viewer = "recruiter";
  }
  const asked = req.headers.get("x-viewer") as Viewer | null;
  if (asked && ORDER.includes(asked) && ORDER.indexOf(asked) < ORDER.indexOf(viewer)) viewer = asked;
  return viewer;
}
