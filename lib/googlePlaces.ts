export interface PlaceResult {
  id: string;
  name: string;
  address: string;
  phone: string;
  website: string;
  googleMapsUrl: string;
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
].join(",");

const API_URL = "https://places.googleapis.com/v1/places:searchText";
const GEOCODE_URL = "https://maps.googleapis.com/maps/api/geocode/json";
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
}

interface ApiResponse {
  places?: ApiPlace[];
  nextPageToken?: string;
}

// --- Geocoding ---

interface LatLng {
  lat: number;
  lng: number;
}

interface Bounds {
  northeast: LatLng;
  southwest: LatLng;
}

interface GeocodeResult {
  center: LatLng;
  bounds: Bounds;
}

export async function geocodeLocation(location: string): Promise<GeocodeResult> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) throw new Error("GOOGLE_MAPS_API_KEY not configured");

  const url = `${GEOCODE_URL}?address=${encodeURIComponent(location)}&key=${apiKey}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Geocoding API error (${res.status})`);
  }

  const data = await res.json();

  if (data.status && data.status !== "OK") {
    console.error(`[Geocoding] API returned status: ${data.status}`, data.error_message ?? "");
    if (data.status === "REQUEST_DENIED") {
      throw new Error(
        "Geocoding API request denied. Make sure the Geocoding API is enabled in your Google Cloud Console " +
        "(APIs & Services → Library → search 'Geocoding API' → Enable)."
      );
    }
    throw new Error(`Geocoding API error: ${data.status} — ${data.error_message ?? "unknown error"}`);
  }

  if (!data.results || data.results.length === 0) {
    throw new Error(`Could not geocode location: "${location}"`);
  }

  const result = data.results[0];
  const geo = result.geometry;

  // Use viewport bounds if available, otherwise fall back to a default radius
  const bounds: Bounds = geo.viewport ?? geo.bounds ?? {
    northeast: { lat: geo.location.lat + 0.1, lng: geo.location.lng + 0.1 },
    southwest: { lat: geo.location.lat - 0.1, lng: geo.location.lng - 0.1 },
  };

  return {
    center: { lat: geo.location.lat, lng: geo.location.lng },
    bounds,
  };
}

// --- Grid generation (rectangles for locationRestriction) ---

interface GridCell {
  rect: LocationRect;
  key: string; // unique key for dedup across rounds
}

export function generateGrid(bounds: Bounds, cellCount: number): GridCell[] {
  const cols = Math.ceil(Math.sqrt(cellCount));
  const rows = Math.ceil(cellCount / cols);

  const latStep = (bounds.northeast.lat - bounds.southwest.lat) / rows;
  const lngStep = (bounds.northeast.lng - bounds.southwest.lng) / cols;

  const cells: GridCell[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (cells.length >= cellCount) break;
      const south = bounds.southwest.lat + latStep * r;
      const north = south + latStep;
      const west = bounds.southwest.lng + lngStep * c;
      const east = west + lngStep;
      cells.push({
        rect: { south, west, north, east },
        key: `${r},${c},${rows}x${cols}`,
      });
    }
  }

  return cells;
}

// --- Single-area search ---

// A rectangular area for locationRestriction
interface LocationRect {
  south: number;
  west: number;
  north: number;
  east: number;
}

const FETCH_TIMEOUT_MS = 6_000; // 6s max per API call

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    clearTimeout(timer);
    // Retry once on 500 errors (Google transient failures)
    if (res.status >= 500) {
      console.warn(`[Places] Got ${res.status}, retrying once after 1s...`);
      await sleep(1000);
      const retry = await fetch(url, init);
      return retry;
    }
    return res;
  } catch (err) {
    clearTimeout(timer);
    if (err instanceof DOMException && err.name === "AbortError") {
      // Timeout — don't retry, just fail fast so we move on
      throw new Error(`Google API timed out (${FETCH_TIMEOUT_MS / 1000}s)`);
    }
    throw err;
  }
}

export async function searchPlaces(
  query: string,
  location: string,
  maxResults: number,
  restriction?: LocationRect
): Promise<PlaceResult[]> {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY;
  if (!apiKey || apiKey === "YOUR_API_KEY_HERE") {
    throw new Error(
      "GOOGLE_MAPS_API_KEY is not configured. Add it to .env.local"
    );
  }

  const cellLabel = restriction
    ? `[${restriction.south.toFixed(3)},${restriction.west.toFixed(3)}]`
    : "[no-restriction]";

  const seen = new Set<string>();
  const results: PlaceResult[] = [];
  let pageToken: string | undefined;
  let pageNum = 0;

  while (results.length < maxResults) {
    pageNum++;
    const body: Record<string, unknown> = {
      textQuery: restriction ? query : `${query} in ${location}`,
      pageSize: PAGE_SIZE,
    };
    if (restriction) {
      body.locationRestriction = {
        rectangle: {
          low: { latitude: restriction.south, longitude: restriction.west },
          high: { latitude: restriction.north, longitude: restriction.east },
        },
      };
    }
    if (pageToken) {
      body.pageToken = pageToken;
    }

    console.log(`${cellLabel} Fetching page ${pageNum}...`);
    const fetchStart = Date.now();

    const res = await fetchWithTimeout(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": apiKey,
        "X-Goog-FieldMask": FIELD_MASK,
      },
      body: JSON.stringify(body),
    });

    const fetchMs = Date.now() - fetchStart;

    if (!res.ok) {
      const text = await res.text();
      console.error(`${cellLabel} API error (${res.status}) after ${fetchMs}ms: ${text.slice(0, 200)}`);
      throw new Error(`Google Places API error (${res.status}): ${text}`);
    }

    const data: ApiResponse = await res.json();

    if (!data.places || data.places.length === 0) {
      console.log(`${cellLabel} Page ${pageNum}: 0 results (${fetchMs}ms) — done with cell`);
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
      });

      if (results.length >= maxResults) break;
    }

    pageToken = data.nextPageToken;
    console.log(`${cellLabel} Page ${pageNum}: ${data.places.length} results in ${fetchMs}ms (cell total: ${results.length}, hasMore: ${pageToken ? "yes" : "no"})`);
    if (!pageToken) break;
    if (results.length >= maxResults) break; // Don't sleep if we already have enough

    await sleep(PAGE_DELAY_MS);
  }

  console.log(`${cellLabel} Cell complete: ${results.length} results across ${pageNum} pages`);
  return results;
}

// --- Wide search: iterative grid-based parallel search ---

const GRID_CONCURRENCY = 4; // Keep low to avoid Google throttling
const MAX_ROUNDS = 8; // More rounds since each is fast now
const ROUND_COOLDOWN_MS = 1500; // Pause between rounds to avoid rate limits

export interface WideSearchCallbacks {
  onProgress?: (message: string) => void;
  onPlaces?: (places: PlaceResult[]) => void;
}

// Simple concurrency limiter for grid cells
async function runWithConcurrency(tasks: (() => Promise<void>)[], concurrency: number) {
  const executing = new Set<Promise<void>>();
  for (const task of tasks) {
    const p = task().then(() => { executing.delete(p); });
    executing.add(p);
    if (executing.size >= concurrency) {
      await Promise.race(executing);
    }
  }
  await Promise.all(executing);
}

export async function searchPlacesWide(
  query: string,
  location: string,
  maxResults: number,
  callbacks?: WideSearchCallbacks
): Promise<PlaceResult[]> {
  // For small searches, skip geocoding overhead
  if (maxResults <= 60) {
    callbacks?.onProgress?.("Searching Google Places...");
    const results = await searchPlaces(query, location, maxResults);
    callbacks?.onPlaces?.(results);
    return results;
  }

  // Step 1: Geocode the location
  callbacks?.onProgress?.("Geocoding location...");
  console.log(`[Wide] Geocoding "${location}"...`);
  let geo;
  try {
    geo = await geocodeLocation(location);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`[Wide] Geocoding failed, falling back to single query: ${msg}`);
    callbacks?.onProgress?.(`Geocoding unavailable — running single-area search`);
    const results = await searchPlaces(query, location, maxResults);
    callbacks?.onPlaces?.(results);
    return results;
  }

  console.log(`[Wide] Geocoded to center: ${geo.center.lat.toFixed(4)},${geo.center.lng.toFixed(4)} | bounds: SW(${geo.bounds.southwest.lat.toFixed(4)},${geo.bounds.southwest.lng.toFixed(4)}) NE(${geo.bounds.northeast.lat.toFixed(4)},${geo.bounds.northeast.lng.toFixed(4)})`);

  // Step 2: Search the city, then expand outward into surrounding areas
  const seen = new Set<string>();
  const allResults: PlaceResult[] = [];
  let totalCellsSearched = 0;

  let currentBounds = geo.bounds;
  const CELLS_PER_ROUND = 16; // 4x4 grid per round

  for (let round = 0; round < MAX_ROUNDS; round++) {
    if (allResults.length >= maxResults) break;

    const grid = generateGrid(currentBounds, CELLS_PER_ROUND);

    const latSpan = (currentBounds.northeast.lat - currentBounds.southwest.lat).toFixed(3);
    const lngSpan = (currentBounds.northeast.lng - currentBounds.southwest.lng).toFixed(3);
    console.log(`\n[Round ${round + 1}/${MAX_ROUNDS}] ${grid.length} cells | bounds span: ${latSpan}° lat × ${lngSpan}° lng | need ${maxResults - allResults.length} more results`);

    const expanding = round > 0 ? " + surrounding areas" : "";
    callbacks?.onProgress?.(
      `Searching ${grid.length} areas${expanding}... Found ${allResults.length} businesses so far`
    );

    // Only grab first page (20) per cell — no pagination delays.
    // Breadth across many cells beats depth in one cell.
    const maxPerCell = 20;
    let newInThisRound = 0;
    const roundStart = Date.now();

    const tasks = grid.map((cell, cellIdx) => async () => {
      if (allResults.length >= maxResults) {
        console.log(`  [Cell ${cellIdx + 1}/${grid.length}] Skipped — already at maxResults`);
        return;
      }

      try {
        const cellStart = Date.now();
        const cellResults = await searchPlaces(query, location, maxPerCell, cell.rect);
        const cellMs = Date.now() - cellStart;

        const newResults: PlaceResult[] = [];
        for (const place of cellResults) {
          if (allResults.length + newResults.length >= maxResults) break;
          if (!seen.has(place.id)) {
            seen.add(place.id);
            newResults.push(place);
          }
        }

        if (newResults.length > 0) {
          allResults.push(...newResults);
          newInThisRound += newResults.length;
          callbacks?.onPlaces?.(newResults);
        }

        totalCellsSearched++;
        callbacks?.onProgress?.(
          `Searched ${totalCellsSearched} areas${expanding}... Found ${allResults.length} businesses so far`
        );

        console.log(`  [Cell ${cellIdx + 1}/${grid.length}] ${cellResults.length} found, ${newResults.length} new, ${cellMs}ms (total unique: ${allResults.length})`);
      } catch (err) {
        totalCellsSearched++;
        const msg = err instanceof Error ? err.message.slice(0, 120) : String(err);
        console.error(`  [Cell ${cellIdx + 1}/${grid.length}] ERROR: ${msg}`);
      }
    });

    await runWithConcurrency(tasks, GRID_CONCURRENCY);

    const roundMs = Date.now() - roundStart;
    console.log(`[Round ${round + 1}] Done in ${(roundMs / 1000).toFixed(1)}s — ${newInThisRound} new results (total: ${allResults.length}/${maxResults})`);

    if (allResults.length >= maxResults) break;

    // Cooldown before next round to avoid Google throttling
    console.log(`[Wide] Cooling down ${ROUND_COOLDOWN_MS}ms before next round...`);
    callbacks?.onProgress?.(`Found ${allResults.length} so far — expanding search area...`);
    await sleep(ROUND_COOLDOWN_MS);

    // Expand bounds outward for the next round
    const latSize = currentBounds.northeast.lat - currentBounds.southwest.lat;
    const lngSize = currentBounds.northeast.lng - currentBounds.southwest.lng;
    currentBounds = {
      southwest: {
        lat: currentBounds.southwest.lat - latSize,
        lng: currentBounds.southwest.lng - lngSize,
      },
      northeast: {
        lat: currentBounds.northeast.lat + latSize,
        lng: currentBounds.northeast.lng + lngSize,
      },
    };
    console.log(`[Wide] Expanding bounds → SW(${currentBounds.southwest.lat.toFixed(4)},${currentBounds.southwest.lng.toFixed(4)}) NE(${currentBounds.northeast.lat.toFixed(4)},${currentBounds.northeast.lng.toFixed(4)})`);
  }

  console.log(`\n[Wide] COMPLETE: ${allResults.length} total results across ${totalCellsSearched} cells, ${Math.min(allResults.length, maxResults)} returned`);
  return allResults.slice(0, maxResults);
}
