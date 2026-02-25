import { NextRequest } from "next/server";
import { z } from "zod";
import { searchPlacesWide } from "@/lib/googlePlaces";
import { scanWebsite, createLimiter } from "@/lib/websiteScan";

export const runtime = "nodejs";

const RequestSchema = z.object({
  query: z.string().min(1, "Category/query is required"),
  location: z.string().min(1, "Location is required"),
  maxResults: z.number().int().min(1).max(1000).default(30),
});

export interface SearchResult {
  name: string;
  address: string;
  phone: string;
  website: string;
  googleMapsUrl: string;
  scannedEmails: string[];
  scannedPhones: string[];
  contactPageUrl: string;
}

// SSE event types
export type SSEEvent =
  | { type: "progress"; message: string }
  | { type: "places"; results: SearchResult[] }
  | { type: "scan"; index: number; scan: { emails: string[]; phones: string[]; contactPageUrl: string } }
  | { type: "done"; meta: { query: string; location: string; totalResults: number; scannedWebsites: number } }
  | { type: "error"; message: string };

function sseFormat(event: SSEEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

export async function POST(req: NextRequest) {
  const body = await req.json();
  const parsed = RequestSchema.safeParse(body);

  if (!parsed.success) {
    return new Response(
      JSON.stringify({ error: parsed.error.issues.map((i) => i.message).join(", ") }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const { query, location, maxResults } = parsed.data;

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: SSEEvent) => {
        try {
          controller.enqueue(new TextEncoder().encode(sseFormat(event)));
        } catch {
          // Stream may be closed
        }
      };

      try {
        // Scan limiter — shared across the whole request so scans start
        // immediately as places arrive (parallel with ongoing Google search)
        const concurrency = parseInt(process.env.APP_WEBSITE_CONCURRENCY ?? "15", 10);
        const scanLimit = createLimiter(concurrency);
        const scanPromises: Promise<void>[] = [];
        let globalIndex = 0; // tracks the index each place will have in the final list
        let scannedCount = 0;
        let totalWithWebsite = 0;

        const places = await searchPlacesWide(query, location, maxResults, {
          onProgress: (message) => send({ type: "progress", message }),
          onPlaces: (newPlaces) => {
            // Convert to SearchResult and stream immediately
            const searchResults: SearchResult[] = newPlaces.map((p) => ({
              name: p.name,
              address: p.address,
              phone: p.phone,
              website: p.website,
              googleMapsUrl: p.googleMapsUrl,
              scannedEmails: [],
              scannedPhones: [],
              contactPageUrl: "",
            }));
            send({ type: "places", results: searchResults });

            // Immediately kick off website scans for these places (runs in parallel)
            const batchStartIndex = globalIndex;
            newPlaces.forEach((p, i) => {
              const placeIndex = batchStartIndex + i;
              if (p.website) {
                totalWithWebsite++;
                scanPromises.push(
                  scanLimit(async () => {
                    const result = await scanWebsite(p.website);
                    scannedCount++;
                    send({
                      type: "scan",
                      index: placeIndex,
                      scan: {
                        emails: result.emails,
                        phones: result.phones,
                        contactPageUrl: result.contactPageUrl,
                      },
                    });
                    if (scannedCount % 15 === 0) {
                      send({ type: "progress", message: `Scanned ${scannedCount} websites...` });
                    }
                  })
                );
              }
            });
            globalIndex += newPlaces.length;
          },
        });

        // If no places were streamed via callback (small search path), send them now
        if (globalIndex === 0 && places.length > 0) {
          const searchResults: SearchResult[] = places.map((p) => ({
            name: p.name,
            address: p.address,
            phone: p.phone,
            website: p.website,
            googleMapsUrl: p.googleMapsUrl,
            scannedEmails: [],
            scannedPhones: [],
            contactPageUrl: "",
          }));
          send({ type: "places", results: searchResults });

          // Start scans for these too
          places.forEach((p, i) => {
            if (p.website) {
              totalWithWebsite++;
              scanPromises.push(
                scanLimit(async () => {
                  const result = await scanWebsite(p.website);
                  scannedCount++;
                  send({
                    type: "scan",
                    index: i,
                    scan: {
                      emails: result.emails,
                      phones: result.phones,
                      contactPageUrl: result.contactPageUrl,
                    },
                  });
                })
              );
            }
          });
          globalIndex = places.length;
        }

        const totalResults = globalIndex;

        if (totalResults === 0) {
          send({ type: "done", meta: { query, location, totalResults: 0, scannedWebsites: 0 } });
          controller.close();
          return;
        }

        // Wait for all in-flight website scans to finish
        if (scanPromises.length > 0) {
          send({ type: "progress", message: `Finishing website scans (${scannedCount}/${totalWithWebsite})...` });
          await Promise.all(scanPromises);
        }

        send({
          type: "done",
          meta: {
            query,
            location,
            totalResults,
            scannedWebsites: scannedCount,
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Internal server error";
        send({ type: "error", message });
      } finally {
        try {
          controller.close();
        } catch {
          // Already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    },
  });
}
