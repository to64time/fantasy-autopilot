import { redirect } from "next/navigation";

/** The old Scorecard page now lives under each league (Oct 22 2026); the Hawks' daily grades are on /l/hawks/scorecard. */
export default function Scorecard() {
  redirect("/l/hypeseason/scorecard");
}
