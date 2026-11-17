import type { NextConfig } from "next";

const config: NextConfig = {
  reactStrictMode: true,
  // Local review screenshots load the dev server from 127.0.0.1.
  allowedDevOrigins: ["127.0.0.1"],
  // The floating dev badge sits over the page in review screenshots and the demo recording.
  devIndicators: false,
};

export default config;
