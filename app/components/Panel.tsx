import type { ReactNode } from "react";
import { Callout, Flex, Heading, Text } from "@radix-ui/themes";

/** The frame every owner page shares: what it is, its actions, then a scrolling body. */
export function Panel({ title, about, actions, children }: { title: string; about: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel" aria-label={title}>
      <Flex justify="between" align="start" gap="3" wrap="wrap" className="panel-head">
        <div className="panel-title">
          <Heading as="h2" size="5">
            {title}
          </Heading>
          <Text size="2" color="gray" as="p" mt="1">
            {about}
          </Text>
        </div>
        {actions && (
          <Flex gap="2" align="center" wrap="wrap">
            {actions}
          </Flex>
        )}
      </Flex>
      <div className="panel-body">{children}</div>
    </section>
  );
}

/** Stands in for a list that is loading or has nothing to show. */
export function Empty({ children }: { children: ReactNode }) {
  return (
    <Flex align="center" justify="center" p="6" className="panel-empty">
      <Text size="2" color="gray" align="center">
        {children}
      </Text>
    </Flex>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <Callout.Root color="red" size="1" mb="3" role="alert">
      <Callout.Text>{children}</Callout.Text>
    </Callout.Root>
  );
}
