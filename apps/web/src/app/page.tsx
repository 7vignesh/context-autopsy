import Link from "next/link";
import { redirect } from "next/navigation";
import { getDataSource } from "@/lib/data/index.js";
import { isStaticExport, staticBasePath } from "@/lib/static-export";

/**
 * The dashboard opens on the featured investigation. With none, it opens the list.
 * A server build redirects with HTTP; the static GitHub Pages export emits a zero-second meta
 * refresh (and a link) because a static host has no redirect function.
 */
export default async function Home() {
  const source = await getDataSource();
  const featured = await source.featuredId();
  const target =
    featured.ok && featured.value !== null
      ? `/investigations/${featured.value}`
      : "/investigations";
  if (isStaticExport(process.env)) {
    return (
      <div className="mx-auto max-w-md py-12 text-[13px] text-mute">
        <meta httpEquiv="refresh" content={`0; url=${staticBasePath(process.env)}${target}`} />
        <p>The dashboard opens on the featured investigation.</p>
        <p className="mt-2">
          <Link href={target} className="text-accent hover:underline">
            Continue to the featured investigation
          </Link>
        </p>
      </div>
    );
  }
  redirect(target);
}
