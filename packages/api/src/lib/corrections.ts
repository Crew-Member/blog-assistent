import type { CorrectionInput } from "../ai/types.js";
import { stripHtml } from "./extract.js";

export interface PostSnapshot {
  title: string | null;
  metaDescription: string | null;
  excerpt: string | null;
  contentHtml: string | null;
}

export type Change = { kind: "replaced" | "removed" | "added"; before?: string; after?: string };

const FOOTER_RE = /\n?<p><em>Stand:[\s\S]*?<\/em><\/p>\s*$/;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const norm = (s: string) => s.toLowerCase().replace(/[^a-zäöüß0-9]+/g, " ").trim();

/** Textbloecke (Absaetze, Ueberschriften, Listenpunkte, Zitate, Tabellenzeilen) ohne die vom System angehaengte Fusszeile. */
export function htmlBlocks(html: string): string[] {
  return html
    .replace(FOOTER_RE, "")
    .split(/<\/(?:p|h[1-6]|li|blockquote|tr)\s*>/i)
    .map((part) => stripHtml(part).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** Wortmengen-Aehnlichkeit zweier Texte, 0 bis 1: Anteil gemeinsamer Woerter am kuerzeren Text (bei sehr kurzen Texten Jaccard), damit auch gekuerzte Neufassungen als Ersetzung erkannt werden. */
export function similarity(a: string, b: string): number {
  const wa = new Set(norm(a).split(" ").filter(Boolean));
  const wb = new Set(norm(b).split(" ").filter(Boolean));
  if (wa.size === 0 || wb.size === 0) return 0;
  let common = 0;
  for (const w of wa) if (wb.has(w)) common++;
  return Math.min(wa.size, wb.size) >= 3 ? common / Math.min(wa.size, wb.size) : common / (wa.size + wb.size - common);
}

/** Vergleich zweier Blocklisten (laengste gemeinsame Teilfolge); aufeinanderfolgende Streichungen und Ergaenzungen werden bei genug Aehnlichkeit zu einer Ersetzung gepaart. */
export function diffBlocks(before: string[], after: string[]): Change[] {
  const a = before.map(norm);
  const b = after.map(norm);
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);

  const out: Change[] = [];
  let removed: string[] = [];
  let added: string[] = [];
  const flush = () => {
    const usedAdds = new Set<number>();
    for (const r of removed) {
      let best = -1;
      let bestScore = 0.5;
      added.forEach((x, k) => {
        if (usedAdds.has(k)) return;
        const score = similarity(r, x);
        if (score > bestScore) {
          best = k;
          bestScore = score;
        }
      });
      if (best >= 0) {
        usedAdds.add(best);
        out.push({ kind: "replaced", before: r, after: added[best]! });
      } else out.push({ kind: "removed", before: r });
    }
    added.forEach((x, k) => {
      if (!usedAdds.has(k)) out.push({ kind: "added", after: x });
    });
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      i++;
      j++;
    } else if (j >= m || (i < n && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) removed.push(before[i++]!);
    else added.push(after[j++]!);
  }
  flush();
  return out;
}

/** Korrekturen eines Beitrags: Ersatz-, Streich- und Ergaenzungsstellen, geaenderter Titel bzw. Meta-Description und die Anweisungen an die Nachschaerfung. */
export function correctionsOf(title: string, original: PostSnapshot, current: PostSnapshot, instructions: string[], maxChanges = 14): CorrectionInput {
  const changes = diffBlocks(htmlBlocks(original.contentHtml ?? ""), htmlBlocks(current.contentHtml ?? ""));
  // Ersetzungen zuerst: Sie zeigen den Stil am deutlichsten.
  const rank = { replaced: 0, removed: 1, added: 2 } as const;
  const picked = [...changes].sort((x, y) => rank[x.kind] - rank[y.kind]).slice(0, maxChanges);
  const changed = (a: string | null, b: string | null) => norm(a ?? "") !== norm(b ?? "");
  return {
    title,
    ...(original.title && current.title && changed(original.title, current.title) ? { titleChange: { before: original.title, after: current.title } } : {}),
    ...(original.metaDescription && current.metaDescription && changed(original.metaDescription, current.metaDescription) ? { metaChange: { before: original.metaDescription, after: current.metaDescription } } : {}),
    instructions: instructions.slice(0, 10),
    changes: picked.map((c) => ({ kind: c.kind, ...(c.before ? { before: clip(c.before, 350) } : {}), ...(c.after ? { after: clip(c.after, 350) } : {}) })),
  };
}

export const hasCorrections = (c: CorrectionInput): boolean => c.changes.length > 0 || Boolean(c.titleChange) || Boolean(c.metaChange) || c.instructions.length > 0;
