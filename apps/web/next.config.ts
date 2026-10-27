import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@fa/core", "@fa/db", "@fa/notify", "@fa/decisions", "@fa/rules", "@fa/connector-manual", "@fa/planner"],
  serverExternalPackages: ["postgres", "@electric-sql/pglite"],
};
export default config;
