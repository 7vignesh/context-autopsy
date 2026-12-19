import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DataProblem } from "@/components/data-problem";
import { CaseHeader } from "@/components/investigation/case-header";
import { ContextEvidence } from "@/components/investigation/context-evidence";
import { FailureSummary } from "@/components/investigation/failure-summary";
import { Recommendation } from "@/components/investigation/recommendation";
import { ReplayComparison } from "@/components/investigation/replay-comparison";
import { TechnicalDetails } from "@/components/investigation/technical-details";
import { Timeline } from "@/components/investigation/timeline";
import { getDataSource } from "@/lib/data/index.js";

const ID = /^inv_[0-9a-f-]{36}$/;

/** Every investigation in the dataset is rendered as its own static page in a static export. */
export async function generateStaticParams(): Promise<{ id: string }[]> {
  const rows = await (await getDataSource()).list();
  return rows.ok ? rows.value.map((row) => ({ id: row.id })) : [];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  if (!ID.test(id)) return { title: "Not found" };
  const found = await (await getDataSource()).get(id);
  return { title: found.ok ? found.value.title : "Investigation" };
}

export default async function InvestigationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The ID is checked before it reaches the data source. It is never used as a path or a query.
  if (!ID.test(id)) notFound();
  const found = await (await getDataSource()).get(id);
  if (!found.ok) {
    if (found.error.kind === "not_found") notFound();
    return <DataProblem error={found.error} />;
  }
  const inv = found.value;
  return (
    <article>
      <CaseHeader inv={inv} />
      <FailureSummary inv={inv} />
      <Timeline events={inv.timeline} />
      <ContextEvidence context={inv.context} />
      <ReplayComparison
        replay={inv.replay}
        investigationId={inv.id}
        seed={inv.technical.seed}
        repetitions={inv.technical.repetitions}
        evidenceMode={inv.evidenceMode}
      />
      <Recommendation inv={inv} />
      <TechnicalDetails inv={inv} />
    </article>
  );
}
