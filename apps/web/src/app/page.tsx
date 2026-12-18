import { redirect } from "next/navigation";
import { getDataSource } from "@/lib/data/index.js";

/** The dashboard opens on the featured investigation. With none, it opens the list. */
export default async function Home() {
  const source = await getDataSource();
  const featured = await source.featuredId();
  redirect(
    featured.ok && featured.value !== null
      ? `/investigations/${featured.value}`
      : "/investigations",
  );
}
