// NYC Department of Buildings permit records, from NYC Open Data
// ("DOB NOW: Build - Approved Permits", dataset rbx6-tga4). Free, no key.
// A permit is a government record of who is building what at an address, so it
// is stronger evidence for the project checks than a news article.
import type { PermitRecord } from "./types";

const DATASET = "https://data.cityofnewyork.us/resource/rbx6-tga4.json";

const WORDS: Record<string, string> = {
  ST: "STREET", STR: "STREET", AVE: "AVENUE", AV: "AVENUE", BLVD: "BOULEVARD", PKWY: "PARKWAY", PKY: "PARKWAY",
  RD: "ROAD", PL: "PLACE", DR: "DRIVE", LN: "LANE", CT: "COURT", TER: "TERRACE", HWY: "HIGHWAY", EXPY: "EXPRESSWAY", TPKE: "TURNPIKE", SQ: "SQUARE",
  E: "EAST", W: "WEST", N: "NORTH", S: "SOUTH", FT: "FORT", MT: "MOUNT",
};

// "E. 13th St" and "EAST   13 STREET" both become "EAST 13 STREET".
export function streetKey(street: string) {
  return street
    .toUpperCase()
    .replace(/[.,#]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => WORDS[w] ?? w.replace(/^(\d+)(ST|ND|RD|TH)$/, "$1"))
    .join(" ");
}

const BOROUGHS = ["Manhattan", "Brooklyn", "Queens", "Bronx", "Staten Island"];
const day = (s?: string) => (s ? s.slice(0, 10) : null);

export interface PermitQuery {
  house_number: string;
  street_name: string;
  zip_code?: string;
  borough?: string;
}

export interface PermitLookup {
  records: PermitRecord[];
  sourceUrl: string;
}

export async function nycPermitLookup(q: PermitQuery): Promise<PermitLookup> {
  const house = q.house_number.trim();
  const zip = q.zip_code?.match(/\d{5}/)?.[0];
  const borough = BOROUGHS.find((b) => b.toLowerCase() === q.borough?.trim().toLowerCase().replace(/^the /, ""));
  if (!house || !q.street_name.trim()) throw new Error("house_number and street_name are required");
  if (!zip && !borough) throw new Error("Give a zip_code or a borough (Manhattan, Brooklyn, Queens, Bronx, Staten Island)");

  // The cited link is kept short and plain so the agent can copy it exactly:
  // a citation that differs by one character is dropped as unretrieved.
  const filter = new URLSearchParams({ house_no: house, ...(zip ? { zip_code: zip } : { borough: borough! }) });
  const sourceUrl = `${DATASET}?${filter}`;
  const res = await fetch(`${sourceUrl}&${new URLSearchParams({ $order: "issued_date DESC", $limit: "200" })}`, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`NYC Open Data ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const rows = (await res.json()) as Record<string, string | undefined>[];

  // Same house number and zip can exist on two streets, so match the street here.
  const want = streetKey(q.street_name);
  const seen = new Set<string>();
  const records: PermitRecord[] = [];
  for (const r of rows) {
    const have = streetKey(r.street_name ?? "");
    if (!have || !(have === want || have.includes(want) || want.includes(have))) continue;
    const id = r.work_permit ?? `${r.job_filing_number}-${r.work_type}-${r.issued_date}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const cost = Number(r.estimated_job_costs);
    records.push({
      permit: r.work_permit ?? r.job_filing_number ?? "",
      jobFiling: r.job_filing_number ?? "",
      address: `${r.house_no} ${streetKey(r.street_name ?? "")}, ${r.borough ?? ""} ${r.zip_code ?? ""}`.trim(),
      workType: r.work_type ?? "",
      permittee: r.applicant_business_name ?? "",
      owner: r.owner_business_name ?? "",
      status: r.permit_status ?? "",
      issued: day(r.issued_date),
      expires: day(r.expired_date),
      estimatedCost: Number.isFinite(cost) && cost > 0 ? cost : null,
      description: (r.job_description ?? "").slice(0, 300),
    });
  }
  // The General Construction permit names the general contractor, so it goes first.
  const gc = (r: PermitRecord) => (r.workType === "General Construction" ? 0 : 1);
  records.sort((a, b) => gc(a) - gc(b));
  return { records: records.slice(0, 15), sourceUrl };
}
