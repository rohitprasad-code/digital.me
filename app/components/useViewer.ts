"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchViewer, type ViewerInfo } from "./admin_fetch";

/** Until the server says otherwise, everyone gets the visitor's page. */
const VISITOR: ViewerInfo = { viewer: "public", ownerLogin: false };

export function useViewer(): ViewerInfo & { refresh: () => Promise<void> } {
  const [info, setInfo] = useState(VISITOR);
  const refresh = useCallback(async () => {
    try {
      setInfo(await fetchViewer());
    } catch {
      // The chat works without knowing; the server checks every request anyway.
    }
  }, []);
  useEffect(() => {
    let alive = true;
    fetchViewer()
      .then((found) => alive && setInfo(found))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return { ...info, refresh };
}
