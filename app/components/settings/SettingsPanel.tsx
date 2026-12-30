"use client";

import { Box, Tabs } from "@radix-ui/themes";
import { Panel } from "../Panel";
import { ProfileSettings } from "./ProfileSettings";
import { ModesSettings } from "./ModesSettings";
import { McpSettings } from "./McpSettings";
import { KnowledgeSettings } from "./KnowledgeSettings";

/** Everything that makes the twin someone's own, saved in the workspace folder. */
export function SettingsPanel() {
  return (
    <Panel title="Settings" about="Saved in the workspace folder on the server. Changes apply to the next answer.">
      <Tabs.Root defaultValue="profile">
        <Tabs.List>
          <Tabs.Trigger value="profile">Profile</Tabs.Trigger>
          <Tabs.Trigger value="modes">Modes &amp; prompt</Tabs.Trigger>
          <Tabs.Trigger value="mcp">MCP servers</Tabs.Trigger>
          <Tabs.Trigger value="knowledge">Knowledge</Tabs.Trigger>
        </Tabs.List>
        <Box pt="4">
          <Tabs.Content value="profile">
            <ProfileSettings />
          </Tabs.Content>
          <Tabs.Content value="modes">
            <ModesSettings />
          </Tabs.Content>
          <Tabs.Content value="mcp">
            <McpSettings />
          </Tabs.Content>
          <Tabs.Content value="knowledge">
            <KnowledgeSettings />
          </Tabs.Content>
        </Box>
      </Tabs.Root>
    </Panel>
  );
}
