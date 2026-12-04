import { assertPublicHttpUrl } from "./netguard.js";
import { fetchSitePosts } from "./wordpress.js";

export type CheckStatus = "ok" | "warn" | "fail" | "info";
export interface VisibilityCheck {
  id: string;
  group: "crawler" | "technik" | "beitrag";
  label: string;
  status: CheckStatus;
  message: string;
}
export interface VisibilityReport {
  checkedAt: string;
  baseUrl: string;
  samplePost?: { title: string; url: string };
  checks: VisibilityCheck[];
}

type Fetcher = typeof fetch;

/** Crawler, die den Zugriff auf die Website entscheiden: Suchmaschinen, KI-Suchen und KI-Training. */
export const CRAWLERS: { agent: string; label: string; kind: "search" | "ai-search" | "training" }[] = [
  { agent: "Googlebot", label: "Google Suche", kind: "search" },
  { agent: "Bingbot", label: "Bing (auch Datenquelle für einige KI-Suchen)", kind: "search" },
  { agent: "OAI-SearchBot", label: "ChatGPT-Suche (OpenAI)", kind: "ai-search" },
  { agent: "ChatGPT-User", label: "ChatGPT beim Abruf einer Seite (OpenAI)", kind: "ai-search" },
  { agent: "Claude-SearchBot", label: "Claude-Suche (Anthropic)", kind: "ai-search" },
  { agent: "Claude-User", label: "Claude beim Abruf einer Seite (Anthropic)", kind: "ai-search" },
  { agent: "PerplexityBot", label: "Perplexity", kind: "ai-search" },
  { agent: "GPTBot", label: "OpenAI Training", kind: "training" },
  { agent: "ClaudeBot", label: "Anthropic Training", kind: "training" },
  { agent: "Google-Extended", label: "Google KI-Training (Gemini)", kind: "training" },
  { agent: "Applebot-Extended", label: "Apple KI-Training", kind: "training" },
  { agent: "CCBot", label: "Common Crawl (Trainingsdaten vieler KI-Modelle)", kind: "training" },
];

interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; path: string }[];
}

export function parseRobots(text: string): { groups: RobotsGroup[]; sitemaps: string[] } {
  const groups: RobotsGroup[] = [];
  const sitemaps: string[] = [];
  let current: RobotsGroup | undefined;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = (m[1] ?? "").toLowerCase();
    const value = (m[2] ?? "").trim();
    if (key === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (key === "user-agent") {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    } else if ((key === "allow" || key === "disallow") && current) {
      current.rules.push({ allow: key === "allow", path: value });
    }
    lastWasAgent = false;
  }
  return { groups, sitemaps };
}

const patternToRegex = (path: string) => new RegExp("^" + path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$"));

/** Darf der Crawler den Pfad abrufen? Es gilt die Gruppe mit dem Namen des Crawlers, sonst die Gruppe "*"; längste Regel gewinnt, bei Gleichstand Allow. */
export function robotsAllows(robots: { groups: RobotsGroup[] }, agent: string, path: string): boolean {
  const name = agent.toLowerCase();
  const group = robots.groups.find((g) => g.agents.includes(name)) ?? robots.groups.find((g) => g.agents.includes("*"));
  if (!group) return true;
  let best: { allow: boolean; length: number } | undefined;
  for (const rule of group.rules) {
    if (!rule.path) continue; // "Disallow:" ohne Pfad erlaubt alles
    if (!patternToRegex(rule.path).test(path)) continue;
    if (!best || rule.path.length > best.length || (rule.path.length === best.length && rule.allow)) best = { allow: rule.allow, length: rule.path.length };
  }
  return best ? best.allow : true;
}

interface Page {
  status: number;
  text: string;
  headers: Headers;
}

async function getPage(url: string, fetcher: Fetcher): Promise<Page | undefined> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    try {
      await assertPublicHttpUrl(current);
      const res = await fetcher(current, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "user-agent": "kdsb-blog-assistent (Auffindbarkeits-Check)", accept: "text/html,text/plain,application/xml;q=0.9,*/*;q=0.5" } });
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        current = new URL(res.headers.get("location")!, current).toString();
        continue;
      }
      const text = (await res.text()).slice(0, 2_000_000);
      return { status: res.status, text, headers: res.headers };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

const attr = (tag: string, name: string) => new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(2, 4).find((v) => v !== undefined);
const metaContent = (html: string, key: "name" | "property", value: string): string | undefined => {
  for (const m of html.matchAll(/<meta\s[^>]*>/gi)) {
    if (attr(m[0], key)?.toLowerCase() === value) return attr(m[0], "content");
  }
  return undefined;
};

/** @type-Werte und Eckdaten des Artikels aus den JSON-LD-Blöcken (auch in @graph). */
export function readJsonLd(html: string): { types: string[]; article?: Record<string, unknown>; people: Set<string> } {
  const nodes: Record<string, unknown>[] = [];
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") {
      const obj = value as Record<string, unknown>;
      nodes.push(obj);
      if (obj["@graph"]) visit(obj["@graph"]);
    }
  };
  for (const m of html.matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      visit(JSON.parse((m[1] ?? "").trim()));
    } catch {
      /* ungültiger Block: ignorieren */
    }
  }
  const typesOf = (n: Record<string, unknown>) => (Array.isArray(n["@type"]) ? n["@type"] : [n["@type"]]).filter((t): t is string => typeof t === "string");
  const types = [...new Set(nodes.flatMap(typesOf))];
  const article = nodes.find((n) => typesOf(n).some((t) => /^(Blog)?Posting$|^Article$|^NewsArticle$|^BlogPosting$/.test(t)));
  const people = new Set(nodes.filter((n) => typesOf(n).some((t) => t === "Person" || t === "Organization") && typeof n["name"] === "string").map((n) => String(n["@id"] ?? n["name"])));
  return { types, ...(article ? { article } : {}), people };
}

const stripHost = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "").toLowerCase();

export async function checkSiteVisibility(baseUrl: string, fetcher: Fetcher = fetch, now = new Date()): Promise<VisibilityReport> {
  const origin = new URL(baseUrl).origin;
  const checks: VisibilityCheck[] = [];
  const add = (id: string, group: VisibilityCheck["group"], label: string, status: CheckStatus, message: string) => checks.push({ id, group, label, status, message });

  const home = await getPage(`${origin}/`, fetcher);
  const robotsPage = await getPage(`${origin}/robots.txt`, fetcher);
  let samplePost: { title: string; url: string } | undefined;
  try {
    const posts = await fetchSitePosts(origin, { count: 1 }, fetcher);
    if (posts[0]?.url) samplePost = { title: posts[0].title, url: posts[0].url };
  } catch {
    /* ohne Beispielbeitrag nur die allgemeinen Prüfungen */
  }
  const samplePath = samplePost ? new URL(samplePost.url).pathname : "/";

  // --- Crawler (robots.txt) -------------------------------------------------
  const robotsOk = robotsPage && robotsPage.status === 200 && !/<html/i.test(robotsPage.text.slice(0, 300));
  const robots = robotsOk ? parseRobots(robotsPage!.text) : { groups: [], sitemaps: [] };
  if (!robotsOk) {
    add("robots", "crawler", "robots.txt", "info", "Keine robots.txt gefunden: Für Crawler ist alles erlaubt. Das ist unkritisch; eine robots.txt erlaubt es, die Sitemap zu nennen.");
  } else {
    add("robots", "crawler", "robots.txt", "ok", "Vorhanden und lesbar.");
  }
  for (const c of CRAWLERS) {
    const allowedHome = robotsAllows(robots, c.agent, "/");
    const allowedPost = robotsAllows(robots, c.agent, samplePath);
    const blocked = !allowedHome || !allowedPost;
    const label = `${c.agent} (${c.label})`;
    if (!blocked) add(`bot-${c.agent}`, "crawler", label, "ok", "Darf Beiträge abrufen.");
    else if (c.kind === "search") add(`bot-${c.agent}`, "crawler", label, "fail", "Ausgesperrt: Die Beiträge können in dieser Suchmaschine nicht erscheinen. In der robots.txt prüfen (auch Rank Math → Allgemein → robots.txt bearbeiten).");
    else if (c.kind === "ai-search") add(`bot-${c.agent}`, "crawler", label, "warn", "Ausgesperrt: Die Beiträge können in dieser KI-Suche nicht als Quelle erscheinen. Wenn das nicht gewollt ist, die Sperre in der robots.txt aufheben.");
    else add(`bot-${c.agent}`, "crawler", label, "info", "Ausgesperrt: Die Beiträge werden nicht für das Training verwendet. Das ist eine bewusste Entscheidung; auf die Auffindbarkeit in KI-Suchen hat sie meist keinen Einfluss.");
  }

  // --- Technik ---------------------------------------------------------------
  if (!home) add("home", "technik", "Startseite erreichbar", "fail", "Die Startseite konnte nicht abgerufen werden (Adresse, Zertifikat oder Firewall prüfen).");
  else if (home.status !== 200) add("home", "technik", "Startseite erreichbar", "fail", `Die Startseite antwortet mit Status ${home.status}.`);
  else add("home", "technik", "Startseite erreichbar", "ok", "Antwortet mit Status 200.");
  add("https", "technik", "HTTPS", origin.startsWith("https://") ? "ok" : "fail", origin.startsWith("https://") ? "Die Website nutzt HTTPS." : "Die Adresse beginnt mit http://: Suchmaschinen bevorzugen HTTPS.");

  const sitemapCandidates = [...robots.sitemaps, `${origin}/sitemap_index.xml`, `${origin}/sitemap.xml`, `${origin}/wp-sitemap.xml`];
  let sitemapUrl: string | undefined;
  for (const u of [...new Set(sitemapCandidates)].slice(0, 5)) {
    const page = await getPage(u, fetcher);
    if (page && page.status === 200 && /<(urlset|sitemapindex)/i.test(page.text)) {
      sitemapUrl = u;
      break;
    }
  }
  if (!sitemapUrl) add("sitemap", "technik", "XML-Sitemap", "warn", "Keine Sitemap gefunden. Rank Math erzeugt sie unter Rank Math → Sitemap-Einstellungen; in der Search Console einreichen.");
  else add("sitemap", "technik", "XML-Sitemap", robots.sitemaps.length ? "ok" : "warn", robots.sitemaps.length ? `Vorhanden (${sitemapUrl}) und in der robots.txt genannt.` : `Vorhanden (${sitemapUrl}), aber nicht in der robots.txt genannt. Eine Zeile „Sitemap: …“ erleichtert Crawlern das Finden.`);

  const llms = await getPage(`${origin}/llms.txt`, fetcher);
  add("llms", "technik", "llms.txt", "info", llms && llms.status === 200 && !/<html/i.test(llms.text.slice(0, 300)) ? "Vorhanden. Ein belegter Einfluss auf KI-Antworten ist nicht bekannt." : "Nicht vorhanden. Das ist unkritisch: Ein belegter Einfluss auf KI-Antworten ist nicht bekannt.");

  if (home && home.status === 200) {
    const noindex = /noindex/i.test(metaContent(home.text, "name", "robots") ?? "") || /noindex/i.test(home.headers.get("x-robots-tag") ?? "");
    add("home-noindex", "technik", "Startseite indexierbar", noindex ? "fail" : "ok", noindex ? "Die Startseite trägt „noindex“. In WordPress unter Einstellungen → Lesen die Sichtbarkeit für Suchmaschinen prüfen." : "Kein „noindex“ gefunden.");
    add("lang", "technik", "Sprache der Seite", /<html[^>]*\slang\s*=\s*["'][a-z]{2}/i.test(home.text) ? "ok" : "warn", /<html[^>]*\slang\s*=\s*["'][a-z]{2}/i.test(home.text) ? "Die Sprache ist angegeben." : "Im HTML-Tag fehlt lang=\"de\".");
  }

  // --- Beispielbeitrag -------------------------------------------------------
  if (!samplePost) {
    add("sample", "beitrag", "Beispielbeitrag", "info", "Es konnte kein Beitrag über die WordPress-Schnittstelle gelesen werden; die Beitragsprüfung entfällt.");
  } else {
    const page = await getPage(samplePost.url, fetcher);
    if (!page || page.status !== 200) {
      add("sample", "beitrag", "Beispielbeitrag", "fail", `Der neueste Beitrag („${samplePost.title}“) ist nicht abrufbar${page ? ` (Status ${page.status})` : ""}.`);
    } else {
      const html = page.text;
      const noindex = /noindex/i.test(metaContent(html, "name", "robots") ?? "") || /noindex/i.test(page.headers.get("x-robots-tag") ?? "");
      add("post-noindex", "beitrag", "Beitrag indexierbar", noindex ? "fail" : "ok", noindex ? "Der Beitrag trägt „noindex“ und erscheint nicht in Suchmaschinen." : "Kein „noindex“ gefunden.");
      const canonical = (() => {
        for (const m of html.matchAll(/<link\s[^>]*>/gi)) if (attr(m[0], "rel")?.toLowerCase() === "canonical") return attr(m[0], "href");
        return undefined;
      })();
      if (!canonical) add("canonical", "beitrag", "Canonical-Link", "warn", "Kein Canonical-Link gefunden (Rank Math setzt ihn normalerweise).");
      else if (stripHost(canonical) !== stripHost(samplePost.url)) add("canonical", "beitrag", "Canonical-Link", "warn", `Der Canonical-Link zeigt auf eine andere Adresse (${canonical}).`);
      else add("canonical", "beitrag", "Canonical-Link", "ok", "Zeigt auf den Beitrag selbst.");
      const description = metaContent(html, "name", "description");
      add("meta-description", "beitrag", "Meta-Description", description && description.trim().length >= 50 ? "ok" : "warn", description ? `Vorhanden (${description.trim().length} Zeichen).` : "Fehlt: Suchmaschinen wählen dann selbst einen Auszug.");
      const h1 = (html.match(/<h1[\s>]/gi) ?? []).length;
      add("h1", "beitrag", "Hauptüberschrift (H1)", h1 === 1 ? "ok" : "warn", h1 === 1 ? "Genau eine H1." : `${h1} H1-Überschriften gefunden; empfohlen ist genau eine (das ist meist eine Theme-Einstellung).`);
      const ogTitle = metaContent(html, "property", "og:title");
      const ogImage = metaContent(html, "property", "og:image");
      add("open-graph", "beitrag", "Open Graph (Vorschau beim Teilen)", ogTitle && ogImage ? "ok" : "warn", ogTitle && ogImage ? "Titel und Vorschaubild sind gesetzt." : `Es fehlt: ${[!ogTitle && "og:title", !ogImage && "og:image"].filter(Boolean).join(", ")}. Das Beitragsbild und Rank Math → Titel & Meta → Social Meta prüfen.`);

      const ld = readJsonLd(html);
      if (ld.types.length === 0) add("schema", "beitrag", "Strukturierte Daten (Schema.org)", "warn", "Keine strukturierten Daten gefunden. Rank Math erzeugt Article-Daten, wenn Schema aktiviert ist (Rank Math → Titel & Meta → Beiträge → Schema-Typ).");
      else if (!ld.article) add("schema", "beitrag", "Strukturierte Daten (Schema.org)", "warn", `Gefunden: ${ld.types.join(", ")}, aber kein Article/BlogPosting. Rank Math → Titel & Meta → Beiträge → Schema-Typ „Article“ wählen.`);
      else {
        add("schema", "beitrag", "Strukturierte Daten (Schema.org)", "ok", `Artikel-Daten vorhanden (${ld.types.join(", ")}).`);
        const author = ld.article["author"];
        const hasAuthor = typeof author === "string" ? author.trim().length > 0 : Boolean(author) && (typeof (author as { name?: unknown }).name === "string" || (typeof (author as { "@id"?: unknown })["@id"] === "string" && ld.people.has(String((author as { "@id": string })["@id"]))));
        add("schema-author", "beitrag", "Autor in den Daten", hasAuthor ? "ok" : "warn", hasAuthor ? "Ein Autor ist angegeben." : "Kein Autor in den Artikel-Daten. Für Rechtsthemen sind nachvollziehbare Autoren ein wichtiges Qualitätssignal: Autorenprofil in WordPress mit Namen, Titel und Kurzvita pflegen.");
        const dates = ld.article["datePublished"] && ld.article["dateModified"];
        add("schema-dates", "beitrag", "Veröffentlichungs- und Änderungsdatum", dates ? "ok" : "warn", dates ? "Beide Daten sind angegeben." : "datePublished oder dateModified fehlt. Aktualität ist für Suchmaschinen und KI-Systeme ein Auswahlkriterium.");
      }
    }
  }
  return { checkedAt: now.toISOString(), baseUrl: origin, ...(samplePost ? { samplePost } : {}), checks };
}
