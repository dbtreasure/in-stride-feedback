import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Agents SDK is server-only; keep it out of the bundler's way.
  serverExternalPackages: ["@openai/agents"],
};

export default nextConfig;
