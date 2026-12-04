import { explainAiError } from "./ai/errors.js";
import type { ClusterResult } from "./ai/types.js";
import { urlKey } from "./lib/html.js";
import { demandPeriods, summarizeDemand, type GscRow } from "./lib/gsc.js";
import { withUsageContext } from "./lib/usage.js";
import { fetchAllSitePosts, fetchLinkGraph } from "./lib/wordpress.js";
import type { PipelineDeps } from "./pipeline.js";

export interface ClusterMember {
  title: string;
  url: string;
  /** Verlinkt dieser Beitrag auf die Hauptseite? (nur wenn die Verlinkung gelesen werden konnte) */
  linksToPillar: boolean;
  /** Anzahl Links auf andere Beitraege desselben Clusters */
  linksOut: number;
  /** Anzahl Beitraege des Clusters, die auf diesen verlinken */
  linksIn: number;
  isPillar: boolean;
}

export interface ClusterGap {
  title: string;
  keyword: string;
  angle: string;
  why: string;
  pillar?: boolean;
  ideaId?: string;
}

export interface ClusterRow {
  name: string;
  summary: string;
  area: string;
  pillarTitle: string;
  pillarUrl: string;
  members: ClusterMember[];
  gaps: ClusterGap[];
  linksChecked: number;
}

type Post = { n: number; title: string; url: string };

const clip = (s: string, n: number) => s.trim().slice(0, n);

/** Wandelt das KI-Ergebnis in Zeilen um: ungueltige Nummern fallen weg, jeder Beitrag gehoert hoechstens einem Cluster, Verlinkung wird aus dem Linkgraphen berechnet. */
export function buildClusterRows(result: ClusterResult, posts: Post[], graph: Map<string, Set<string>>): ClusterRow[] {
  const byN = new Map(posts.map((p) => [p.n, p]));
  const used = new Set<number>();
  const rows: ClusterRow[] = [];
  for (const c of result.clusters.slice(0, 10)) {
    const memberPosts = [...new Set(c.members)].filter((n) => byN.has(n) && !used.has(n)).map((n) => byN.get(n)!);
    const pillar = c.pillarPost !== null && byN.has(c.pillarPost) && !used.has(c.pillarPost) ? byN.get(c.pillarPost)! : undefined;
    if (pillar && !memberPosts.includes(pillar)) memberPosts.push(pillar);
    if (memberPosts.length === 0 && c.gaps.length === 0 && !c.pillarSuggestion) continue;
    memberPosts.forEach((p) => used.add(p.n));

    const keys = new Map(memberPosts.map((p) => [p.n, urlKey(p.url)]));
    const pillarKey = pillar ? keys.get(pillar.n) : undefined;
    const inbound = new Map<number, number>();
    for (const p of memberPosts) for (const q of memberPosts) if (p !== q && graph.get(keys.get(q.n)!)?.has(keys.get(p.n)!)) inbound.set(p.n, (inbound.get(p.n) ?? 0) + 1);
    const members: ClusterMember[] = memberPosts.map((p) => {
      const out = graph.get(keys.get(p.n)!);
      return {
        title: clip(p.title, 200),
        url: p.url,
        linksToPillar: Boolean(pillarKey && out?.has(pillarKey)),
        linksOut: out ? memberPosts.filter((q) => q !== p && out.has(keys.get(q.n)!)).length : 0,
        linksIn: inbound.get(p.n) ?? 0,
        isPillar: p === pillar,
      };
    });
    members.sort((a, b) => Number(b.isPillar) - Number(a.isPillar) || b.linksIn - a.linksIn);

    const gaps: ClusterGap[] = [
      ...(!pillar && c.pillarSuggestion ? [{ ...cleanIdea(c.pillarSuggestion), pillar: true } as ClusterGap] : []),
      ...c.gaps.slice(0, 6).map(cleanIdea),
    ];
    // Luecken, die einem vorhandenen Beitragstitel fast gleichen, sind keine Luecken.
    const titles = new Set(posts.map((p) => normTitle(p.title)));
    const gapsClean = gaps.filter((g) => g.title && !titles.has(normTitle(g.title)));
    rows.push({
      name: clip(c.name, 120),
      summary: clip(c.summary, 300),
      area: clip(c.area, 80),
      pillarTitle: pillar ? clip(pillar.title, 200) : "",
      pillarUrl: pillar?.url ?? "",
      members,
      gaps: gapsClean,
      linksChecked: graph.size > 0 ? members.filter((m) => graph.has(urlKey(m.url))).length : 0,
    });
  }
  return rows;
}

const normTitle = (t: string) => t.toLowerCase().replace(/[^a-zäöüß0-9]+/g, " ").trim();
const cleanIdea = (i: { title: string; keyword: string; angle: string; why: string }): ClusterGap => ({ title: clip(i.title, 200), keyword: clip(i.keyword, 120), angle: clip(i.angle, 400), why: clip(i.why, 400) });

/** Analysiert die vorhandenen Beitraege einer Website und ersetzt die gespeicherten Themencluster. Wirft bei Fehlern mit verstaendlicher Meldung. */
export function analyzeClusters(deps: PipelineDeps, siteId: string, now = new Date()): Promise<{ clusters: number; posts: number }> {
  return withUsageContext({ siteId }, () => analyzeClustersRun(deps, siteId, now));
}

async function analyzeClustersRun(deps: PipelineDeps, siteId: string, now: Date): Promise<{ clusters: number; posts: number }> {
  const { prisma, ai } = deps;
  const site = await prisma.site.findUniqueOrThrow({ where: { id: siteId } });
  if (!site.baseUrl.trim() && !site.portfolio.trim()) throw new Error("Bei der Website sind weder Adresse noch Themenportfolio eingetragen.");
  try {
    const found = site.baseUrl.trim() ? await fetchAllSitePosts(site.baseUrl, 3, deps.fetcher as never).catch(() => []) : [];
    const posts: Post[] = found.slice(0, 200).map((p, i) => ({ n: i + 1, title: p.title, url: p.url }));
    const excerpts = new Map(found.slice(0, 200).map((p, i) => [i + 1, p.excerpt]));
    const graph = posts.length && site.baseUrl.trim() ? await fetchLinkGraph(site.baseUrl, deps.fetcher as never, 200).catch(() => new Map<string, Set<string>>()) : new Map<string, Set<string>>();

    // Suchanfragen der Website (optional) gewichten die Luecken.
    let demand = "";
    const sc = deps.searchConsole;
    if (site.gscProperty && sc?.configured()) {
      try {
        const periods = demandPeriods(now);
        const [current, before] = await Promise.all([sc.queries(site.gscProperty, ...periods.current), sc.queries(site.gscProperty, ...periods.previous)]);
        demand = summarizeDemand(current as GscRow[], before as GscRow[]);
      } catch {
        demand = "";
      }
    }
    const result = await ai.clusterTopics({
      site: { name: site.name, language: site.language, audience: site.audience, tone: site.tone, styleGuide: site.styleGuide },
      portfolio: site.portfolio,
      posts: posts.map((p) => ({ n: p.n, title: p.title, excerpt: excerpts.get(p.n) ?? "" })),
      ...(demand ? { demand } : {}),
    });
    const rows = buildClusterRows(result, posts, graph);
    const info = `${posts.length} Beiträge ausgewertet, ${rows.length} Themencluster${graph.size === 0 && posts.length ? "; die interne Verlinkung konnte nicht gelesen werden" : ""}${result.unassigned.length ? `; ${result.unassigned.length} Beiträge ohne Cluster` : ""}.`;
    await prisma.$transaction([
      prisma.topicCluster.deleteMany({ where: { siteId } }),
      prisma.topicCluster.createMany({
        data: rows.map((r, i) => ({ siteId, name: r.name, summary: r.summary, area: r.area, pillarTitle: r.pillarTitle, pillarUrl: r.pillarUrl, members: r.members as never, gaps: r.gaps as never, linksChecked: r.linksChecked, position: i })),
      }),
      prisma.site.update({ where: { id: siteId }, data: { clusterAnalyzedAt: now, clusterInfo: info.slice(0, 400) } }),
    ]);
    return { clusters: rows.length, posts: posts.length };
  } catch (error) {
    throw new Error(explainAiError(error));
  }
}
