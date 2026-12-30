"use client";

import { useEffect, useState } from "react";
import { Text } from "@radix-ui/themes";
import type { HealthReport } from "@/utils/health";

const CHECK_EVERY_MS = 60_000;

const STATES = {
  ok: { color: "var(--green-9)", text: "Ready to answer" },
  degraded: { color: "var(--amber-9)", text: "Answering on a backup model" },
  down: { color: "var(--red-9)", text: "Can't answer right now" },
};

/** Whether the twin can answer, from the server's own health check. */
export function TwinStatus() {
  const [status, setStatus] = useState<HealthReport["status"] | null>(null);

  useEffect(() => {
    let alive = true;
    const check = async () => {
      if (document.hidden) return;
      let next: HealthReport["status"] = "down";
      try {
        // A 503 still says which state it is in.
        next = ((await (await fetch("/api/health")).json()) as HealthReport).status;
      } catch {
        // No reply at all: down.
      }
      if (alive) setStatus(next in STATES ? next : "down");
    };
    void check();
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);

  return (
    <Text size="1" color="gray" as="div" role="status" className="twin-status">
      <span className="twin-status-dot" style={{ backgroundColor: status ? STATES[status].color : "var(--gray-8)" }} />
      {status ? STATES[status].text : "Checking…"}
    </Text>
  );
}
