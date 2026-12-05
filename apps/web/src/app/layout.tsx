import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DocumentLanguage } from "./language-settings";
import "./globals.css";

// Rendered in English on the server; the browser's saved interface language applies once the page has loaded.
export const metadata: Metadata = {
  title: "Draw Your Life — Film studio",
  description: "Plan your story and make it into an animated film, right on your own computer.",
};

export default function RootLayout({ children }: { readonly children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <DocumentLanguage />
        {children}
      </body>
    </html>
  );
}
