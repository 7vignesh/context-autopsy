import type { Metadata } from "next";
import { DataProblem } from "@/components/data-problem";
import { FeaturedCase } from "@/components/featured-case";
import { InvestigationList } from "@/components/investigation-list";
import { getDataSource } from "@/lib/data/index.js";
import type { InvestigationDetail } from "@context-autopsy/dashboard-schema";

export const metadata: Metadata = { title: "Investigations" };

export default async function InvestigationsPage() {
  const source = await getDataSource();
  const rows = await source.list();
  const info = source.info();
  let featured: InvestigationDetail | undefined;
  if (rows.ok) {
    const id = await source.featuredId();
    if (id.ok && id.value !== null) {
      const found = await source.get(id.value);
      if (found.ok) featured = found.value;
    }
  }
  return (
    <div>
      <header className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Investigations</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-mute">
          Each investigation replays a failed agent run with its context changed, and reports what
          happened to the verified outcome. An observed change is evidence, not proof of cause.
        </p>
      </header>
      {rows.ok ? (
        <>
          {featured === undefined ? null : (
            <FeaturedCase inv={featured} total={rows.value.length} mode={info.mode} />
          )}
          <div id="all" className="scroll-mt-24 pt-8">
            <h2 className="mb-4 text-[15px] font-semibold text-ink">All investigations</h2>
            <InvestigationList rows={rows.value} />
          </div>
        </>
      ) : (
        <DataProblem error={rows.error} />
      )}
    </div>
  );
}
