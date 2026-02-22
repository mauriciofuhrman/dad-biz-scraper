"use client";

import { useState } from "react";

interface SearchResult {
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

interface SearchResponse {
  meta: {
    query: string;
    location: string;
    totalResults: number;
    scannedWebsites: number;
  };
  results: SearchResult[];
}

function escapeCSV(val: string): string {
  if (val.includes(",") || val.includes('"') || val.includes("\n")) {
    return '"' + val.replace(/"/g, '""') + '"';
  }
  return val;
}

function downloadCSV(results: SearchResult[], query: string, location: string) {
  const headers = [
    "Name",
    "Address",
    "Phone",
    "Website",
    "Google Maps",
    "Rating",
    "Rating Count",
    "Scanned Emails",
    "Scanned Phones",
    "Contact Page",
  ];

  const rows = results.map((r) => [
    escapeCSV(r.name),
    escapeCSV(r.address),
    escapeCSV(r.phone),
    escapeCSV(r.website),
    escapeCSV(r.googleMapsUrl),
    r.rating != null ? String(r.rating) : "",
    r.ratingCount != null ? String(r.ratingCount) : "",
    escapeCSV(r.scannedEmails.join("; ")),
    escapeCSV(r.scannedPhones.join("; ")),
    escapeCSV(r.contactPageUrl),
  ]);

  const csv = [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");

  const date = new Date().toISOString().slice(0, 10);
  const safeQuery = query.replace(/[^a-zA-Z0-9]/g, "_");
  const safeLoc = location.replace(/[^a-zA-Z0-9]/g, "_");
  a.href = url;
  a.download = `businesses_${safeQuery}_${safeLoc}_${date}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function Home() {
  const [query, setQuery] = useState("");
  const [location, setLocation] = useState("");
  const [maxResults, setMaxResults] = useState(30);
  const [includeWebsiteScan, setIncludeWebsiteScan] = useState(true);
  const [loading, setLoading] = useState(false);
  const [statusText, setStatusText] = useState("");
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [error, setError] = useState("");

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setResponse(null);
    setLoading(true);
    setStatusText(
      includeWebsiteScan
        ? "Searching Google Places and scanning websites..."
        : "Searching Google Places..."
    );

    try {
      const res = await fetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, location, maxResults, includeWebsiteScan }),
      });

      const data = await res.json();

      if (!res.ok) {
        setError(data.error ?? "Something went wrong");
        return;
      }

      setResponse(data as SearchResponse);
      setStatusText(
        `Found ${data.meta.totalResults} results` +
          (data.meta.scannedWebsites > 0
            ? ` (scanned ${data.meta.scannedWebsites} websites)`
            : "")
      );
    } catch {
      setError("Failed to connect to the server");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="mx-auto px-4 py-8 sm:px-6 lg:px-8">
        <header className="mb-8">
          <h1 className="text-3xl font-bold text-gray-900">
            Local Business Finder
          </h1>
          <p className="mt-1 text-gray-500">
            Find local business contact info — phone, email, website — and
            download as CSV.
          </p>
        </header>

        <form onSubmit={handleSearch} className="mb-8 rounded-lg bg-white p-6 shadow">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <label htmlFor="query" className="block text-sm font-medium text-gray-700">
                Business Category
              </label>
              <input
                id="query"
                type="text"
                required
                placeholder='e.g. "jewelry stores"'
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-gray-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="location" className="block text-sm font-medium text-gray-700">
                Location
              </label>
              <input
                id="location"
                type="text"
                required
                placeholder='e.g. "Houston, TX"'
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-gray-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="maxResults" className="block text-sm font-medium text-gray-700">
                Max Results
              </label>
              <select
                id="maxResults"
                value={maxResults}
                onChange={(e) => setMaxResults(Number(e.target.value))}
                className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-gray-900 shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value={10}>10</option>
                <option value={20}>20</option>
                <option value={30}>30</option>
                <option value={40}>40</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>

            <div className="flex items-end gap-4">
              <label className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={includeWebsiteScan}
                  onChange={(e) => setIncludeWebsiteScan(e.target.checked)}
                  className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                />
                Scan websites
              </label>
            </div>
          </div>

          <div className="mt-4 flex items-center gap-4">
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-2 rounded-md bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading && (
                <svg
                  className="h-4 w-4 animate-spin"
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <circle
                    className="opacity-25"
                    cx="12"
                    cy="12"
                    r="10"
                    stroke="currentColor"
                    strokeWidth="4"
                  />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                  />
                </svg>
              )}
              {loading ? "Searching..." : "Generate"}
            </button>
            {statusText && (
              <span className="text-sm text-gray-500">{statusText}</span>
            )}
          </div>
        </form>

        {error && (
          <div className="mb-6 rounded-md bg-red-50 p-4 text-red-800">
            {error}
          </div>
        )}

        {response && response.results.length === 0 && (
          <div className="mb-6 rounded-md bg-yellow-50 p-4 text-yellow-800">
            No results found. Try a different category or location.
          </div>
        )}

        {response && response.results.length > 0 && (
          <div className="rounded-lg bg-white shadow">
            <div className="flex items-center justify-between border-b px-6 py-4">
              <h2 className="text-lg font-semibold text-gray-900">
                Results ({response.meta.totalResults})
              </h2>
              <button
                onClick={() =>
                  downloadCSV(
                    response.results,
                    response.meta.query,
                    response.meta.location
                  )
                }
                className="inline-flex items-center gap-1 rounded-md bg-green-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-green-700"
              >
                <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
                Download CSV
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full divide-y divide-gray-200 text-sm" style={{ minWidth: "1100px" }}>
                <colgroup>
                  <col style={{ width: "40px" }} />
                  <col style={{ width: "18%" }} />
                  <col style={{ width: "24%" }} />
                  <col style={{ width: "11%" }} />
                  <col style={{ width: "15%" }} />
                  <col style={{ width: "11%" }} />
                  <col style={{ width: "12%" }} />
                  <col style={{ width: "5%" }} />
                  <col style={{ width: "5%" }} />
                </colgroup>
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      #
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Name
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Address
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Phone
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Email(s)
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Website Phones
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Website
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Contact
                    </th>
                    <th className="px-3 py-3 text-left font-medium text-gray-500">
                      Rating
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200">
                  {response.results.map((r, i) => (
                    <tr key={i} className={i % 2 === 0 ? "bg-white" : "bg-gray-50/50"}>
                      <td className="px-3 py-3 text-gray-400">
                        {i + 1}
                      </td>
                      <td className="px-3 py-3 font-medium text-gray-900">
                        {r.googleMapsUrl ? (
                          <a
                            href={r.googleMapsUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-600 hover:underline"
                          >
                            {r.name}
                          </a>
                        ) : (
                          r.name
                        )}
                      </td>
                      <td className="px-3 py-3 text-gray-600">{r.address}</td>
                      <td className="whitespace-nowrap px-3 py-3 text-gray-600">
                        {r.phone && (
                          <a href={`tel:${r.phone}`} className="text-blue-600 hover:underline">
                            {r.phone}
                          </a>
                        )}
                      </td>
                      <td className="px-3 py-3 text-gray-600">
                        {r.scannedEmails.length > 0 && (
                          <div className="flex flex-col gap-0.5">
                            {r.scannedEmails.map((e, j) => (
                              <a
                                key={j}
                                href={`mailto:${e}`}
                                className="text-blue-600 hover:underline break-all"
                              >
                                {e}
                              </a>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-gray-600">
                        {r.scannedPhones.length > 0 && (
                          <div className="flex flex-col gap-0.5">
                            {r.scannedPhones.map((p, j) => (
                              <a key={j} href={`tel:${p}`} className="text-blue-600 hover:underline">
                                {p}
                              </a>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        {r.website && (
                          <a
                            href={r.website}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-blue-600 hover:underline break-all"
                          >
                            {(() => {
                              try {
                                return new URL(r.website).hostname.replace(/^www\./, "");
                              } catch {
                                return r.website;
                              }
                            })()}
                          </a>
                        )}
                      </td>
                      <td className="px-3 py-3 text-center">
                        {r.contactPageUrl && (
                          <a
                            href={r.contactPageUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-block rounded bg-gray-100 px-2 py-0.5 text-xs text-blue-600 hover:bg-gray-200 hover:underline"
                          >
                            Link
                          </a>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-3 text-gray-600">
                        {r.rating != null && (
                          <span>
                            {r.rating.toFixed(1)}
                            {r.ratingCount != null && (
                              <span className="text-gray-400">
                                {" "}
                                ({r.ratingCount})
                              </span>
                            )}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <footer className="mt-8 text-center text-xs text-gray-400">
          This tool is for personal research. Respect businesses&apos; privacy
          and applicable laws.
        </footer>
      </div>
    </div>
  );
}
