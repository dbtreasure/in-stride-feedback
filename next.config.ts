import type { NextConfig } from "next";
import { getProviderMode } from "./lib/ai/provider-mode";

const nextConfig: NextConfig = {
  env: { NEXT_PUBLIC_DISABLE_ANALYTICS: String(getProviderMode(process.env).mode !== "real") },
  // The Agents SDK is server-only; keep it out of the bundler's way.
  serverExternalPackages: ["@openai/agents"],
};

export default nextConfig;
