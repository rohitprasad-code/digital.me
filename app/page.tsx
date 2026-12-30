"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Avatar, Badge, Button, Flex, Heading } from "@radix-ui/themes";
import {
  ArchiveIcon,
  BarChartIcon,
  ChatBubbleIcon,
  CheckCircledIcon,
  ExitIcon,
  FileTextIcon,
  GearIcon,
  LightningBoltIcon,
  LockClosedIcon,
} from "@radix-ui/react-icons";
import { newSessionId, saveChat } from "@/utils/chat_session";
import { requestSignIn, signOut, viewerHeaders } from "./components/admin_fetch";
import { ChatInterface } from "./components/ChatInterface";
import { McpTestPanel } from "./components/McpTestPanel";
import { MemoryExplorer } from "./components/MemoryExplorer";
import { QualityDashboard } from "./components/QualityDashboard";
import { ReportsPanel } from "./components/ReportsPanel";
import { ReviewPanel } from "./components/ReviewPanel";
import { SettingsPanel } from "./components/settings/SettingsPanel";
import { SignInDialog } from "./components/SignInDialog";
import { TwinStatus } from "./components/TwinStatus";
import { initialsOf, useModes } from "./components/useModes";
import { useViewer } from "./components/useViewer";

/** The owner's pages. Everyone else only gets the chat, which is all the server lets them use. */
const PAGES = [
  { id: "chat", label: "Chat", icon: <ChatBubbleIcon /> },
  { id: "review", label: "Review", icon: <CheckCircledIcon /> },
  { id: "memory", label: "Memory", icon: <ArchiveIcon /> },
  { id: "tools", label: "Tools", icon: <LightningBoltIcon /> },
  { id: "quality", label: "Quality", icon: <BarChartIcon /> },
  { id: "reports", label: "Reports", icon: <FileTextIcon /> },
  { id: "settings", label: "Settings", icon: <GearIcon /> },
] as const;

type PageId = (typeof PAGES)[number]["id"];

/** Kept once opened, so a search, a tool's result or unsaved settings survive a look elsewhere. */
const KEPT: PageId[] = ["memory", "tools", "settings"];

const onHashChange = (listener: () => void) => {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
};

/** The open page lives in the address, so reload, back and bookmarks work. */
const useHash = () =>
  useSyncExternalStore(
    onHashChange,
    () => window.location.hash.slice(1),
    () => "",
  );

/** How many facts and failed answers wait for the owner; 0 when it can't be told. */
async function countToReview(): Promise<number> {
  const headers = viewerHeaders();
  const count = async (url: string, list: "facts" | "logs"): Promise<number> => {
    try {
      const res = await fetch(url, { headers });
      return res.ok ? ((await res.json())[list]?.length ?? 0) : 0;
    } catch {
      return 0;
    }
  };
  const [facts, logs] = await Promise.all([count("/api/facts?status=pending", "facts"), count("/api/hallucinations?status=open", "logs")]);
  return facts + logs;
}

export default function Home() {
  const { owner: name } = useModes();
  const { viewer, ownerLogin, refresh } = useViewer();
  const isOwner = viewer === "owner";
  const hash = useHash();
  const page: PageId = (isOwner && PAGES.find((p) => p.id === hash)?.id) || "chat";
  const [opened, setOpened] = useState<PageId[]>([]);
  if (KEPT.includes(page) && !opened.includes(page)) setOpened([...opened, page]);
  const [toReview, setToReview] = useState(0);

  useEffect(() => {
    if (!isOwner) return;
    let alive = true;
    void countToReview().then((n) => alive && setToReview(n));
    return () => {
      alive = false;
    };
  }, [isOwner]);

  const leave = () => {
    signOut();
    // Answers given to the owner can hold private details.
    saveChat({ sessionId: newSessionId(), messages: [] });
    window.location.assign(window.location.pathname);
  };

  const panels: Partial<Record<PageId, ReactNode>> = {
    review: <ReviewPanel onCount={setToReview} />,
    memory: <MemoryExplorer />,
    tools: <McpTestPanel />,
    quality: <QualityDashboard />,
    reports: <ReportsPanel />,
    settings: <SettingsPanel />,
  };

  return (
    <div className="app">
      <header className="app-header">
        <Flex align="center" gap="3" minWidth="0">
          <Avatar fallback={initialsOf(name)} size="3" radius="full" color="indigo" />
          <div className="app-name">
            <Heading as="h1" size="3" truncate>
              {name ? `${name}'s AI twin` : "Digital Me"}
            </Heading>
            <TwinStatus />
          </div>
        </Flex>
        {ownerLogin && (
          <Button variant="ghost" color="gray" size="2" onClick={isOwner ? leave : () => void requestSignIn()} aria-label={isOwner ? "Sign out" : "Owner sign-in"}>
            {isOwner ? <ExitIcon /> : <LockClosedIcon />}
            <span className="wide-only">{isOwner ? "Sign out" : "Owner sign-in"}</span>
          </Button>
        )}
      </header>

      <div className="app-body">
        {isOwner && (
          <nav className="app-nav" aria-label="Pages">
            {PAGES.map(({ id, label, icon }) => (
              <a key={id} href={`#${id}`} aria-current={id === page ? "page" : undefined}>
                {icon}
                <span>{label}</span>
                {id === "review" && toReview > 0 && (
                  <Badge color="amber" variant="solid" radius="full" className="app-nav-count" aria-label={`${toReview} waiting`}>
                    {toReview > 99 ? "99+" : toReview}
                  </Badge>
                )}
              </a>
            ))}
          </nav>
        )}
        <main className="app-main">
          <div className="app-page" hidden={page !== "chat"}>
            <ChatInterface isOwner={isOwner} />
          </div>
          {PAGES.map(({ id }) =>
            id !== "chat" && (id === page || (isOwner && opened.includes(id))) ? (
              <div key={id} className="app-page" hidden={id !== page}>
                {panels[id]}
              </div>
            ) : null,
          )}
        </main>
      </div>
      <SignInDialog onSignedIn={() => void refresh()} />
    </div>
  );
}
