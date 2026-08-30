/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A local 8B vision model processes the three ticket questions
  // sequentially. Keep the reverse proxy alive for the provider's bounded
  // per-question timeouts instead of letting Node reset a healthy request.
  experimental: {
    proxyTimeout: 360_000,
  },
  // The shared packages ship TypeScript source rather than a build artifact, so
  // that a template coordinate edit is picked up by the scanner without a build
  // step standing between the two.
  transpilePackages: ["@samajh/scanner-core", "@samajh/ticket-templates"],
  // Next writes AGENTS.md and CLAUDE.md into the app on first dev run. A
  // CLAUDE.md appearing in the tree silently becomes project instructions, and
  // what this repo tells an agent is a decision for docs/, not for a build tool.
  agentRules: false,
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${process.env.SAMAJH_API_INTERNAL_URL ?? "http://127.0.0.1:8000"}/:path*`,
      },
    ];
  },
};

export default nextConfig;
