// Web search through Tavily. Used by the verification agents to find sources
// that are independent of the invoice itself.
export interface SearchResult {
  title: string;
  url: string;
  content: string;
}

export function tavilyEnabled() {
  return Boolean(process.env.TAVILY_API_KEY);
}

export async function tavilySearch(query: string): Promise<SearchResult[]> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.TAVILY_API_KEY}`,
    },
    body: JSON.stringify({ query, max_results: 5, search_depth: "basic" }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const data = (await res.json()) as { results?: SearchResult[] };
  return (data.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    content: (r.content ?? "").slice(0, 700),
  }));
}
