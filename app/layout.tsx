import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { TopBar } from "@/components/personas/TopBar";
import { currentVisitor } from "@/lib/access/server";
import "./globals.css";
import "./stride.css";

export const metadata: Metadata = {
  title: "Esquire — Legal research assistant (demo)",
  description:
    "A demo legal research assistant that works only with fictional examples.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  // The switcher is offered only past the access gate. It grants nothing by
  // being visible: every page and route checks the role itself.
  const visitor = await currentVisitor();
  return (
    <html lang="en">
      <body>
        {visitor.access === "granted" && <TopBar persona={visitor.persona} />}
        {children}
      </body>
    </html>
  );
}
