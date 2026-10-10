import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@fa/core", "@fa/db", "@fa/notify"],
  serverExternalPackages: ["postgres", "@electric-sql/pglite"],
};
export default config;
