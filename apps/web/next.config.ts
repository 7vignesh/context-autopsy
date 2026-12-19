import type { NextConfig } from "next";

const staticExport = process.env["NEXT_STATIC_EXPORT"] === "1";
const staticBasePath =
  staticExport === false
    ? ""
    : (process.env["NEXT_STATIC_BASE_PATH"] ?? "/context-autopsy").replace(/\/+$/, "");

// The dashboard reads TypeScript sources of the workspace packages, which use NodeNext style
// `.js` import specifiers. The alias lets the bundler find the `.ts` files behind them.
const config: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  ...(staticExport
    ? { output: "export" as const, trailingSlash: true, basePath: staticBasePath }
    : {}),
  transpilePackages: [
    "@context-autopsy/autopsy",
    "@context-autopsy/agent",
    "@context-autopsy/context",
    "@context-autopsy/dashboard-schema",
    "@context-autopsy/storage",
    "@context-autopsy/telemetry",
    "@context-autopsy/verifier",
  ],
  webpack: (webpack, { isServer }) => {
    webpack.resolve.extensionAlias = { ".js": [".ts", ".tsx", ".js"] };
    if (isServer) {
      // node:sqlite is a built-in that the bundler does not know by name. Local mode needs it.
      const externals = Array.isArray(webpack.externals) ? webpack.externals : [];
      webpack.externals = [
        ...externals,
        (
          { request }: { request?: string },
          callback: (error?: Error | null, result?: string) => void,
        ) => (request === "node:sqlite" ? callback(null, "commonjs node:sqlite") : callback()),
      ];
    }
    return webpack;
  },
};

export default config;
