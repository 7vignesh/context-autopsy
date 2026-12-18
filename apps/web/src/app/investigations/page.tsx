import type { Metadata } from "next";
import { DataProblem } from "@/components/data-problem";
import { InvestigationList } from "@/components/investigation-list";
import { getDataSource } from "@/lib/data/index.js";

export const metadata: Metadata = { title: "Investigations" };

export default async function InvestigationsPage() {
  const source = await getDataSource();
  const rows = await source.list();
  return (
    <div>
      <header className="mb-5">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Investigations</h1>
        <p className="mt-1 max-w-2xl text-[13px] text-mute">
          Each investigation replays a failed agent run with its context changed, and reports what
          happened to the verified outcome. An observed change is evidence, not proof of cause.
        </p>
      </header>
      {rows.ok ? <InvestigationList rows={rows.value} /> : <DataProblem error={rows.error} />}
    </div>
  );
}
