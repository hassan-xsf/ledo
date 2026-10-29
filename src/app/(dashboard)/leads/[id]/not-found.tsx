import { SearchX } from "lucide-react";
import { ButtonLink } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";

export default function LeadNotFound() {
  return (
    <EmptyState
      className="mt-16"
      icon={<SearchX />}
      title="Lead not found"
      description="It may have been deleted, or the link is wrong."
      action={<ButtonLink href="/leads">Back to leads</ButtonLink>}
    />
  );
}
