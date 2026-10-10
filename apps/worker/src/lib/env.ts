/** Every secret comes from the hosting platform's encrypted environment, never from the repo or the database. */
function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export const env = {
  databaseUrl: () => req("DATABASE_URL"),
  approvalSecret: () => req("APPROVAL_SECRET"),
  approvalBaseUrl: () => req("APPROVAL_BASE_URL"),
  ntfyServer: () => process.env.NTFY_SERVER ?? "https://ntfy.sh",
  ntfyTopic: () => req("NTFY_TOPIC"),
  slackBotToken: () => process.env.SLACK_BOT_TOKEN,
  slackChannel: () => process.env.SLACK_CHANNEL,
  rawDir: () => process.env.DATA_RAW_DIR ?? "/tmp/fa-raw",
  season: () => Number(process.env.SEASON ?? "2026"),
  timezone: () => process.env.TZ_LOCAL ?? "America/Los_Angeles",
};
