import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "RevOps OS",
  description:
    "Multi-tenant RevOps operating system with BI-grade analytics, forecasting, pipeline management, and operational tooling.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <body className="h-full">{children}</body>
    </html>
  );
}
