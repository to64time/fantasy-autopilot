import { redirect } from "next/navigation";
import { allLeagues } from "@/lib/data";
import { tabOrder } from "@/lib/today";

export const dynamic = "force-dynamic";

/** The app's start page: the first team's tab (the Hawks; Kyle, Nov 21 2026). */
export default async function AppHome() {
  const first = tabOrder(await allLeagues())[0];
  redirect(first ? `/app/${first.id}` : "/inbox");
}
