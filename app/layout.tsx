import type { Metadata } from "next";
import { Theme } from "@radix-ui/themes";
import { Outfit } from "next/font/google";
import "@radix-ui/themes/styles.css";
import "./globals.css";

const outfit = Outfit({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700", "800"],
  variable: "--font-outfit",
});

// Read per request so a name changed in Settings shows without a rebuild.
export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const { getProfile } = await import("@/utils/workspace");
  const name = String(getProfile().profile?.name ?? "").trim();
  return {
    title: name ? `Digital Me - ${name}` : "Digital Me",
    description: "Interactive Digital Twin AI Portfolio",
  };
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={outfit.variable} suppressHydrationWarning>
      <body style={{ fontFamily: "var(--font-outfit), sans-serif" }}>
        <Theme
          appearance="dark"
          accentColor="indigo"
          grayColor="slate"
          radius="large"
          scaling="95%"
        >
          {children}
        </Theme>
      </body>
    </html>
  );
}
