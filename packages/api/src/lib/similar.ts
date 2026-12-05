import { GENERIC_STEMS, stemsOf } from "./gsc.js";

export interface SimilarPost {
  title: string;
  url: string;
  /** 0 bis 1: Anteil der Themenwörter der Idee, die der Beitrag abdeckt */
  score: number;
  level: "identical" | "similar";
}

const specific = (text: string) => stemsOf(text).filter((s) => !GENERIC_STEMS.has(s));

/**
 * Vergleicht eine Themenidee (Titel und Suchbegriff) mit den vorhandenen Beiträgen der Website: Welcher Anteil der eigenständigen Themenwörter
 * (Wortstämme, ohne allgemeine Rechtswörter) steckt im Titel bzw. im Auszug eines Beitrags? Ab 0,75 gilt der Beitrag als (nahezu) identisch,
 * ab 0,5 als ähnlich. Bei drei oder mehr Themenwörtern müssen mindestens zwei übereinstimmen.
 */
export function findSimilar(idea: { title: string; keyword?: string }, posts: { title: string; url: string; excerpt?: string }[], max = 3): SimilarPost[] {
  const wanted = specific(`${idea.title} ${idea.keyword ?? ""}`);
  if (wanted.length === 0) return [];
  const need = wanted.length >= 3 ? 2 : 1;
  const out: SimilarPost[] = [];
  for (const post of posts) {
    const inTitle = new Set(specific(post.title));
    const inText = new Set([...inTitle, ...specific(post.excerpt ?? "")]);
    const hitsTitle = wanted.filter((s) => inTitle.has(s)).length;
    const hitsText = wanted.filter((s) => inText.has(s)).length;
    if (Math.max(hitsTitle, hitsText) < need) continue;
    const score = Math.max(hitsTitle / wanted.length, 0.8 * (hitsText / wanted.length));
    if (score >= 0.5) out.push({ title: post.title, url: post.url, score: Math.round(score * 100) / 100, level: score >= 0.75 ? "identical" : "similar" });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}
