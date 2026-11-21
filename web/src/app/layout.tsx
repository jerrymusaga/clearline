import type { Metadata, Viewport } from "next";
import { Big_Shoulders, Big_Shoulders_Stencil, Parkinsans } from "next/font/google";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { SITE } from "@/lib/config";
import "./globals.css";

// Parkinsans is the reading voice. Big Shoulders is the track's: plates, lane labels and times.
const reading = Parkinsans({ subsets: ["latin"], variable: "--font-parkinsans", display: "swap" });
const track = Big_Shoulders({ subsets: ["latin"], axes: ["opsz"], variable: "--font-big-shoulders", display: "swap" });
const stencil = Big_Shoulders_Stencil({ subsets: ["latin"], axes: ["opsz"], variable: "--font-big-shoulders-stencil", display: "swap" });

const DESCRIPTION =
  "USDC between Base Sepolia and Unichain Sepolia, paid on the other chain about two seconds after you send it. One contract on Reactive Network in between, and nothing else.";

// The preview image is app/opengraph-image.png, a capture of the home page; Next adds its tags.
export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: "Clearline: USDC across chains in about two seconds", template: "%s · Clearline" },
  description: DESCRIPTION,
  openGraph: { type: "website", siteName: "Clearline", url: "/", description: DESCRIPTION },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = { themeColor: "#1769c2" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${reading.variable} ${track.variable} ${stencil.variable}`}>
      <body>
        <Header />
        <main>{children}</main>
        <Footer />
      </body>
    </html>
  );
}
