import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { AdsProvider } from "@/components/ads/provider";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import "./globals.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

export const metadata: Metadata = {
  title: "Pemkab Bojonegoro — Layanan Publik",
  description: "Portal layanan publik Kabupaten Bojonegoro dengan Gov-Agent.",
  icons: {
    icon: "/images/pemkab-logo.png",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="id" className={inter.variable} data-scroll-behavior="smooth">
      <body>
        <AdsProvider>
          <TooltipProvider>{children}</TooltipProvider>
          <Toaster richColors />
        </AdsProvider>
      </body>
    </html>
  );
}
