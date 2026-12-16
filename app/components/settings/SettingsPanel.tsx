"use client";

import { Card, Heading, ScrollArea, Tabs, Text, Box } from "@radix-ui/themes";
import { ProfileSettings } from "./ProfileSettings";
import { ModesSettings } from "./ModesSettings";
import { McpSettings } from "./McpSettings";
import { KnowledgeSettings } from "./KnowledgeSettings";

/** Everything that makes the twin someone's own, saved in the workspace folder. */
export function SettingsPanel() {
  return (
    <Card size="3" style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <Heading size="5">Settings</Heading>
      <Text size="2" color="gray" mb="3">
        Saved in the workspace folder on this machine. Changes apply to the next answer.
      </Text>
      <Tabs.Root defaultValue="profile" style={{ display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 }}>
        <Tabs.List>
          <Tabs.Trigger value="profile">Profile</Tabs.Trigger>
          <Tabs.Trigger value="modes">Modes &amp; prompt</Tabs.Trigger>
          <Tabs.Trigger value="mcp">MCP servers</Tabs.Trigger>
          <Tabs.Trigger value="knowledge">Knowledge</Tabs.Trigger>
        </Tabs.List>
        <ScrollArea style={{ flexGrow: 1, minHeight: 0 }}>
          <Box pt="4" pr="3">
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
        </ScrollArea>
      </Tabs.Root>
    </Card>
  );
}
