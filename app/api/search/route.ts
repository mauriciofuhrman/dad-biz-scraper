import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { searchPlaces, PlaceResult } from "@/lib/googlePlaces";
import { scanWebsite, createLimiter, ScanResult } from "@/lib/websiteScan";

export const runtime = "nodejs";

const RequestSchema = z.object({
  query: z.string().min(1, "Category/query is required"),
  location: z.string().min(1, "Location is required"),
  maxResults: z.number().int().min(1).max(50).default(30),
  includeWebsiteScan: z.boolean().default(true),
});

export interface SearchResult {
  name: string;
  address: string;
  phone: string;
  website: string;
  googleMapsUrl: string;
  rating: number | null;
  ratingCount: number | null;
  scannedEmails: string[];
  scannedPhones: string[];
  contactPageUrl: string;
}

export interface SearchResponse {
  meta: {
    query: string;
    location: string;
    totalResults: number;
    scannedWebsites: number;
  };
  results: SearchResult[];
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = RequestSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues.map((i) => i.message).join(", ") },
        { status: 400 }
      );
    }

    const { query, location, maxResults, includeWebsiteScan } = parsed.data;

    // Step 1: Search Google Places
    let places: PlaceResult[];
    try {
      places = await searchPlaces(query, location, maxResults);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Google Places API error";
      return NextResponse.json({ error: message }, { status: 502 });
    }

    if (places.length === 0) {
      return NextResponse.json(
        {
          meta: { query, location, totalResults: 0, scannedWebsites: 0 },
          results: [],
        } satisfies SearchResponse,
        { status: 200 }
      );
    }

    // Step 2: Optionally scan websites for contact info
    const scanResults = new Map<string, ScanResult>();
    let scannedCount = 0;

    if (includeWebsiteScan) {
      const concurrency = parseInt(
        process.env.APP_WEBSITE_CONCURRENCY ?? "5",
        10
      );
      const limit = createLimiter(concurrency);

      const scanPromises = places
        .filter((p) => p.website)
        .map((p) =>
          limit(async () => {
            const result = await scanWebsite(p.website);
            scanResults.set(p.id, result);
          })
        );

      await Promise.all(scanPromises);
      scannedCount = scanResults.size;
    }

    // Step 3: Combine results
    const results: SearchResult[] = places.map((p) => {
      const scan = scanResults.get(p.id);
      return {
        name: p.name,
        address: p.address,
        phone: p.phone,
        website: p.website,
        googleMapsUrl: p.googleMapsUrl,
        rating: p.rating,
        ratingCount: p.ratingCount,
        scannedEmails: scan?.emails ?? [],
        scannedPhones: scan?.phones ?? [],
        contactPageUrl: scan?.contactPageUrl ?? "",
      };
    });

    const response: SearchResponse = {
      meta: {
        query,
        location,
        totalResults: results.length,
        scannedWebsites: scannedCount,
      },
      results,
    };

    return NextResponse.json(response);
  } catch (err) {
    console.error("Search API error:", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
