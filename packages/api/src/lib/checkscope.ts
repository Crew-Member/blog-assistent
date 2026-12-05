import { stripHtml } from "./extract.js";
import { similarity } from "./corrections.js";

export interface Block {
  html: string;
  text: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-zäöüß0-9]+/g, " ").trim();
const digitsOf = (s: string) => (s.match(/\d[\d.,/]*/g) ?? []).map((d) => d.replace(/[.,/]+$/, "")).sort().join("|");

/** Oberste Blockelemente des Beitrags-HTML (p, Überschriften, Listen, Zitate, Tabellen); lose Textstücke dazwischen zählen als eigener Block. */
export function topLevelBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  const open = /^<(p|h[1-6]|ul|ol|blockquote|table|pre)\b[^>]*>/i;
  let i = 0;
  const push = (fragment: string) => {
    const text = stripHtml(fragment).replace(/\s+/g, " ").trim();
    if (text) blocks.push({ html: fragment.trim(), text });
  };
  while (i < html.length) {
    const rest = html.slice(i);
    const m = open.exec(rest.trimStart());
    const lead = rest.length - rest.trimStart().length;
    if (!m) {
      const next = rest.search(/<(p|h[1-6]|ul|ol|blockquote|table|pre)\b/i);
      const end = next <= 0 ? rest.length : next;
      push(rest.slice(0, end));
      i += end > 0 ? end : rest.length;
      continue;
    }
    const name = m[1]!.toLowerCase();
    const start = i + lead;
    const re = new RegExp(`<${name}\\b[^>]*>|</${name}\\s*>`, "gi");
    re.lastIndex = start;
    let depth = 0;
    let end = html.length;
    for (let t = re.exec(html); t; t = re.exec(html)) {
      depth += t[0].startsWith("</") ? -1 : 1;
      if (depth === 0) {
        end = t.index + t[0].length;
        break;
      }
    }
    push(html.slice(start, end));
    i = end;
  }
  return blocks;
}

export interface CheckPlan {
  blocks: Block[];
  /** Indizes der geaenderten bzw. neuen Bloecke */
  changed: number[];
  /** Anteil der geaenderten Bloecke am Text (nach Zeichen) */
  share: number;
}

/**
 * Welche Abschnitte des neuen Entwurfs weichen vom veroeffentlichten Original ab? Ein Abschnitt gilt als unveraendert, wenn sein Text
 * (normalisiert) im Original vorkommt oder einem Originalabschnitt fast gleicht (Wortueberdeckung ab 0,9) UND dieselben Zahlen, Daten und
 * Aktenzeichen enthaelt - eine geaenderte Zahl macht den Abschnitt immer zum geaenderten.
 */
export function planCheckScope(draftHtml: string, originalHtml: string): CheckPlan {
  const blocks = topLevelBlocks(draftHtml);
  const original = topLevelBlocks(originalHtml);
  const exact = new Set(original.map((b) => norm(b.text)));
  const changed: number[] = [];
  blocks.forEach((b, i) => {
    if (exact.has(norm(b.text))) return;
    const digits = digitsOf(b.text);
    const near = original.some((o) => digitsOf(o.text) === digits && similarity(o.text, b.text) >= 0.9);
    if (!near) changed.push(i);
  });
  const total = blocks.reduce((n, b) => n + b.text.length, 0) || 1;
  const changedLength = changed.reduce((n, i) => n + blocks[i]!.text.length, 0);
  return { blocks, changed, share: changedLength / total };
}

/** HTML mit nur den geaenderten Abschnitten, je mit Marker <!--bN--> davor. */
export function markChanged(plan: CheckPlan): string {
  return plan.changed.map((i) => `<!--b${i}-->\n${plan.blocks[i]!.html}`).join("\n");
}

/** Gliederung (Überschriften) des Gesamtbeitrags fuer den Zusammenhang. */
export function outlineOf(blocks: Block[]): string[] {
  return blocks.filter((b) => /^<h[1-6]\b/i.test(b.html)).map((b) => b.text);
}

/**
 * Setzt die korrigierten Abschnitte aus der Antwort der KI (Marker unveraendert, je einer pro geaendertem Abschnitt, in Reihenfolge) in den
 * vollstaendigen Entwurf ein. Fehlen Marker, kommen unbekannte vor oder ist die Reihenfolge falsch, ist das Ergebnis undefined (dann voll pruefen).
 */
export function mergeChecked(plan: CheckPlan, revised: string): string | undefined {
  const parts = revised.split(/<!--b(\d+)-->/);
  // parts: [vorspann, nr, inhalt, nr, inhalt, ...]
  if (parts[0]?.trim()) return undefined;
  const found: Record<number, string> = {};
  const order: number[] = [];
  for (let k = 1; k < parts.length; k += 2) {
    const n = Number(parts[k]);
    if (!plan.changed.includes(n) || n in found) return undefined;
    found[n] = (parts[k + 1] ?? "").trim();
    order.push(n);
  }
  if (order.length !== plan.changed.length || order.some((n, k) => n !== plan.changed[k])) return undefined;
  return plan.blocks.map((b, i) => (plan.changed.includes(i) ? found[i]! : b.html)).filter(Boolean).join("\n");
}
