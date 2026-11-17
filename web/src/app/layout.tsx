import type { Metadata, Viewport } from "next";
import { Big_Shoulders, Big_Shoulders_Stencil, Parkinsans } from "next/font/google";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import "./globals.css";

// Parkinsans is the reading voice. Big Shoulders is the track's: plates, lane labels and times.
const reading = Parkinsans({ subsets: ["latin"], variable: "--font-parkinsans", display: "swap" });
const track = Big_Shoulders({ subsets: ["latin"], axes: ["opsz"], variable: "--font-big-shoulders", display: "swap" });
const stencil = Big_Shoulders_Stencil({ subsets: ["latin"], axes: ["opsz"], variable: "--font-big-shoulders-stencil", display: "swap" });

export const metadata: Metadata = {
  title: { default: "Clearline: USDC across chains in two seconds", template: "%s · Clearline" },
  description:
    "USDC between Base Sepolia and Unichain Sepolia, paid on the other chain about two seconds after you send it. One contract on Reactive Network in between, and nothing else.",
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
