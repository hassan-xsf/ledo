import { z } from "zod";
import { env } from "@/lib/env";
import type { DiscoveryPage, DiscoveryProvider, DiscoverySearch } from "@/lib/discovery/provider";

const ENDPOINT = "https://places.googleapis.com/v1/places:searchText";

const FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.websiteUri",
  "places.nationalPhoneNumber",
  "places.formattedAddress",
  "places.rating",
  "places.userRatingCount",
  "nextPageToken",
].join(",");

const responseSchema = z.object({
  places: z
    .array(
      z.object({
        id: z.string(),
        displayName: z.object({ text: z.string() }).optional(),
        websiteUri: z.string().optional(),
        nationalPhoneNumber: z.string().optional(),
        formattedAddress: z.string().optional(),
        rating: z.number().optional(),
        userRatingCount: z.number().optional(),
      }),
    )
    .optional(),
  nextPageToken: z.string().optional(),
});

async function apiError(res: Response): Promise<Error> {
  let detail = res.statusText;
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    detail = body.error?.message ?? detail;
  } catch {
    // non-JSON error body
  }
  return new Error(`Google Places ${res.status}: ${detail}`);
}

/** Google Places API (New) Text Search. */
export const googlePlacesProvider: DiscoveryProvider = {
  name: "google_places",

  unavailableReason() {
    return env.GOOGLE_PLACES_API_KEY ? null : "GOOGLE_PLACES_API_KEY is not configured";
  },

  async search({ query, cursor, pageSize = 20 }: DiscoverySearch): Promise<DiscoveryPage> {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": env.GOOGLE_PLACES_API_KEY,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify({ textQuery: query, pageSize, ...(cursor ? { pageToken: cursor } : {}) }),
    });
    if (!res.ok) throw await apiError(res);

    const data = responseSchema.parse(await res.json());
    return {
      places: (data.places ?? []).map((p) => ({
        externalId: p.id,
        businessName: p.displayName?.text ?? "",
        websiteUrl: p.websiteUri,
        phone: p.nationalPhoneNumber,
        address: p.formattedAddress,
        rating: p.rating,
        reviewCount: p.userRatingCount,
      })),
      nextCursor: data.nextPageToken ?? null,
    };
  },
};
