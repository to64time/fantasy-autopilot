import { redirect } from "next/navigation";

/** The old Matchup page now lives under its league (Oct 22 2026). */
export default function Matchup() {
  redirect("/l/hypeseason/matchup");
}
