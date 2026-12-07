import type { NextConfig } from "next";

const config: NextConfig = {
  transpilePackages: ["@fa/autopilot", "@fa/core", "@fa/db", "@fa/notify", "@fa/decisions", "@fa/rules", "@fa/connector-manual", "@fa/planner", "@fa/players"],
  serverExternalPackages: ["postgres", "@electric-sql/pglite"],
};
export default config;
