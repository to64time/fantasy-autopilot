import { redirect } from "next/navigation";

/** The old Team page now lives under its league (Oct 22 2026). */
export default function Team() {
  redirect("/l/hypeseason/lineup");
}
