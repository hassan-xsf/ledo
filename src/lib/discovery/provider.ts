/** A business returned by a discovery source, before it becomes a lead. */
export interface DiscoveredPlace {
  externalId: string;
  businessName: string;
  websiteUrl?: string;
  phone?: string;
  address?: string;
  rating?: number;
  reviewCount?: number;
}

export interface DiscoverySearch {
  query: string;
  /** Opaque pagination token from the previous page. */
  cursor?: string | null;
  pageSize?: number;
}

export interface DiscoveryPage {
  places: DiscoveredPlace[];
  /** Null when there are no more results. */
  nextCursor: string | null;
}

/** A source of businesses: Serper Maps, SerpAPI Maps or Google Places (src/providers). */
export interface DiscoveryProvider {
  /** Stored as leads.source. */
  name: string;
  /** Why the provider can't run (e.g. missing API key), or null when ready. */
  unavailableReason(): string | null | Promise<string | null>;
  search(search: DiscoverySearch): Promise<DiscoveryPage>;
}
