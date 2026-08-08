/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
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
