import { redirect } from "next/navigation";

/** The old Hawks page now lives under its league (Oct 22 2026): today's plan on This week, the roster on Lineup. */
export default function Hawks() {
  redirect("/l/hawks");
}
