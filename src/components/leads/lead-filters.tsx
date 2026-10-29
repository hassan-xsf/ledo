import Link from "next/link";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import type { LeadFilters } from "@/lib/queries/leads";

const HAS_OPTIONS = [
  ["", "Any contact"],
  ["email", "Has email"],
  ["form", "Has form"],
  ["both", "Email and form"],
  ["captcha", "Form with captcha"],
  ["none", "No contact found"],
  ["error", "Has last error"],
] as const;

/** Plain GET form: filters live in the URL so views are linkable. */
export function LeadFilterBar({
  filters,
  campaigns,
}: {
  filters: LeadFilters;
  campaigns: { id: number; name: string }[];
}) {
  const dirty = filters.q || filters.campaignId || filters.has;
  return (
    <form action="/leads" method="get" className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
      {filters.status ? <input type="hidden" name="status" value={filters.status} /> : null}
      {filters.sort !== "updated" ? <input type="hidden" name="sort" value={filters.sort} /> : null}
      {filters.dir === "asc" ? <input type="hidden" name="dir" value="asc" /> : null}
      <div className="relative sm:w-72">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
        <Input
          name="q"
          type="search"
          defaultValue={filters.q}
          placeholder="Search name, domain or email"
          aria-label="Search leads"
          className="pl-8"
        />
      </div>
      <Select name="campaign" defaultValue={filters.campaignId ? String(filters.campaignId) : ""} aria-label="Campaign" className="sm:w-52">
        <option value="">All campaigns</option>
        {campaigns.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
      <Select name="has" defaultValue={filters.has ?? ""} aria-label="Contact details" className="sm:w-48">
        {HAS_OPTIONS.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
      <div className="flex items-center gap-2">
        <Button type="submit" size="md">
          Apply
        </Button>
        {dirty ? (
          <Link href={filters.status ? `/leads?status=${filters.status}` : "/leads"} className="text-xs text-muted hover:text-fg">
            Clear filters
          </Link>
        ) : null}
      </div>
    </form>
  );
}
