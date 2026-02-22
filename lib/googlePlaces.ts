export interface PlaceResult {
  id: string;
  name: string;
  address: string;
  phone: string;
  website: string;
  googleMapsUrl: string;
  rating: number | null;
  ratingCount: number | null;
}

const FIELD_MASK = [
  "nextPageToken",
  "places.id",
  "places.displayName",
  "places.formattedAddress",
  "places.nationalPhoneNumber",
  "places.internationalPhoneNumber",
  "places.websiteUri",
  "places.googleMapsUri",
  "places.rating",
  "places.userRatingCount",
].join(",");

const API_URL = "https://places.googleapis.com/v1/places:searchText";
const PAGE_SIZE = 20;
const PAGE_DELAY_MS = 2000;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ApiPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  websiteUri?: string;
  googleMapsUri?: string;
  rating?: number;
  userRatingCount?: number;
}

interface ApiResponse {
  places?: ApiPlace[];
  nextPageToken?: string;
}

export async function searchPlaces(
  query: string,
  location: string,
  maxResults: number
): Promise<PlaceResult[]> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey || apiKey === "YOUR_API_KEY_HERE") {
    throw new Error(
      "GOOGLE_MAPS_API_KEY is not configured. Add it to .env.local"
    );
  }

  const seen = new Set<string>();
  const results: PlaceResult[] = [];
  let pageToken: string | undefined;

  while (results.length < maxResults) {
    const body: Record<string, unknown> = {
      textQuery: `${query} in ${location}`,
      pageSize: PAGE_SIZE,
    };
    if (pageToken) {
      body.pageToken = pageToken;
    }

    const res = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Google Places API error (${res.status}): ${text}`);
    }

    const data: ApiResponse = await res.json();

    if (!data.places || data.places.length === 0) {
      break;
    }

    for (const place of data.places) {
      const id = place.id ?? "";
      if (!id || seen.has(id)) continue;
      seen.add(id);

      results.push({
        id,
        name: place.displayName?.text ?? "",
        address: place.formattedAddress ?? "",
        phone:
          place.nationalPhoneNumber ??
          place.internationalPhoneNumber ??
          "",
        website: place.websiteUri ?? "",
        googleMapsUrl: place.googleMapsUri ?? "",
        rating: place.rating ?? null,
        ratingCount: place.userRatingCount ?? null,
      });

      if (results.length >= maxResults) break;
    }

    pageToken = data.nextPageToken;
    console.log(`[Places] Page fetched: ${data.places.length} results, total so far: ${results.length}, nextPageToken: ${pageToken ? "yes" : "no"}`);
    if (!pageToken) break;

    // Google requires a short delay before using the next page token
    await sleep(PAGE_DELAY_MS);
  }

  return results;
}
