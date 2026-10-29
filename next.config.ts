import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Playwright and the mailer are server-only and must not be bundled.
  serverExternalPackages: ["playwright", "playwright-core", "nodemailer", "postgres"],
};

export default nextConfig;
