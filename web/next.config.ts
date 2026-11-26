import type { NextConfig } from "next";

// Outside the local devnet, the dev-key module is swapped for an empty one, so no key-signing code ships.
const devkey: Record<string, string> = process.env.NEXT_PUBLIC_NETWORK === "local" ? {} : { "@/lib/devkey": "./src/lib/devkey.off.ts" };

const config: NextConfig = {
  reactStrictMode: true,
  // Local review screenshots load the dev server from 127.0.0.1.
  allowedDevOrigins: ["127.0.0.1"],
  // The floating dev badge sits over the page in review screenshots and the demo recording.
  devIndicators: false,
  turbopack: { resolveAlias: devkey },
};

export default config;
