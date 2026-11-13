import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  // Playwright, the mailer and IMAP client are server-only and must not be bundled.
  serverExternalPackages: ["playwright", "playwright-core", "nodemailer", "imapflow", "postgres"],
};

export default nextConfig;
