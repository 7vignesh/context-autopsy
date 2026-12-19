import Link from "next/link";
import { EmptyState } from "@/components/ui";

export default function NotFound() {
  return (
    <EmptyState
      headingLevel={1}
      title="Page not found"
      action={
        <Link
          href="/investigations"
          className="rounded-md border border-line-strong px-3 py-1.5 text-[13px] text-ink hover:border-faint"
        >
          Back to investigations
        </Link>
      }
    >
      This address does not match a page or an investigation.
    </EmptyState>
  );
}
