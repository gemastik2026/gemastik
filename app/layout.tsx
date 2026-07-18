import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pemkab Bojonegoro — Layanan Publik",
  description: "Portal layanan publik Kabupaten Bojonegoro dengan Gov-Agent.",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
