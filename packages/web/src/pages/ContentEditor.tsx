import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

type Mode = "visual" | "html";

/** Bereinigt das HTML aus dem bearbeitbaren Bereich: nur Tags, die der Beitrag kennt, keine Formatierungsattribute (der Server bereinigt zusätzlich). */
export function cleanEditorHtml(root: HTMLElement): string {
  const clone = root.cloneNode(true) as HTMLElement;
  const rename = (el: Element, tag: string) => {
    const next = document.createElement(tag);
    next.innerHTML = el.innerHTML;
    el.replaceWith(next);
  };
  for (const el of Array.from(clone.querySelectorAll("*")).reverse()) {
    const tag = el.tagName.toLowerCase();
    if (tag === "b") rename(el, "strong");
    else if (tag === "i") rename(el, "em");
    else if (tag === "div") rename(el, "p");
    else if (["span", "font", "u", "mark", "small", "big", "s", "strike"].includes(tag)) el.replaceWith(...Array.from(el.childNodes));
  }
  clone.querySelectorAll("*").forEach((el) => {
    for (const attr of Array.from(el.attributes)) if (!(el.tagName === "A" && (attr.name === "href" || attr.name === "title"))) el.removeAttribute(attr.name);
  });
  // Lose Textstücke (z. B. nach dem Leeren des Feldes) in Absätze fassen, leere Absätze entfernen
  for (const node of Array.from(clone.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE && node.textContent?.trim()) {
      const p = document.createElement("p");
      node.replaceWith(p);
      p.appendChild(node);
    } else if (node.nodeType === Node.TEXT_NODE) node.remove();
  }
  clone.querySelectorAll("p").forEach((p) => {
    if (!p.textContent?.trim() && !p.querySelector("a")) p.remove();
  });
  return clone.innerHTML.trim();
}

/** Springt im Textfeld an eine Stelle: Auswahl setzen und die Stelle ins Bild rollen (gemessen über ein unsichtbares Spiegelfeld). */
function scrollTextareaTo(ta: HTMLTextAreaElement, index: number) {
  const style = getComputedStyle(ta);
  const mirror = document.createElement("div");
  for (const prop of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderLeftWidth", "tabSize"] as const) mirror.style[prop] = style[prop];
  mirror.style.cssText += `;position:absolute;visibility:hidden;white-space:pre-wrap;overflow-wrap:break-word;width:${ta.clientWidth}px;box-sizing:content-box;`;
  mirror.textContent = ta.value.slice(0, index);
  const marker = document.createElement("span");
  marker.textContent = "|";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const top = marker.offsetTop;
  document.body.removeChild(mirror);
  ta.scrollTop = Math.max(0, top - ta.clientHeight / 3);
}

const textRanges = (root: HTMLElement, query: string): Range[] => {
  const ranges: Range[] = [];
  const needle = query.toLowerCase();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = (node.textContent ?? "").toLowerCase();
    for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + needle.length)) {
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + needle.length);
      ranges.push(range);
    }
  }
  return ranges;
};

const htmlMatches = (html: string, query: string): number[] => {
  const hits: number[] = [];
  const hay = html.toLowerCase();
  const needle = query.toLowerCase();
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) hits.push(at);
  return hits;
};

/** Quelltext lesbar machen: nach jedem Blockende ein Zeilenumbruch (idempotent). */
const prettyHtml = (html: string) => html.replace(/(<\/(?:p|h[1-6]|li|ul|ol|blockquote|table)>)(?!\s*\n)/gi, "$1\n");

type HighlightApi = { highlights?: { set: (name: string, value: unknown) => void; delete: (name: string) => void } };

/**
 * Bearbeitung des Beitragstextes: direkt in der Ansicht (wie später im Beitrag) oder im HTML-Quelltext, mit Gliederung zum Anspringen
 * und Suche in beiden Ansichten. Änderungen gehen über onChange an die Seite (Speichern dort).
 */
export function ContentEditor({ title, value, onChange }: { title: string; value: string; onChange: (html: string) => void }) {
  const [mode, setMode] = useState<Mode>("visual");
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(0);
  const [count, setCount] = useState(0);
  const visual = useRef<HTMLDivElement>(null);
  const source = useRef<HTMLTextAreaElement>(null);

  const headings = useMemo(() => {
    const doc = new DOMParser().parseFromString(value, "text/html");
    return Array.from(doc.body.querySelectorAll("h2,h3")).map((h) => ({ level: h.tagName === "H2" ? 2 : 3, text: (h.textContent ?? "").trim() }));
  }, [value]);

  // Ansicht (neu) füllen: beim Wechsel der Ansicht und wenn sich der Text von außen ändert (z. B. KI-Nachschärfung); während des Tippens nie.
  useLayoutEffect(() => {
    const el = visual.current;
    if (mode !== "visual" || !el) return;
    if (document.activeElement !== el && cleanEditorHtml(el) !== value) el.innerHTML = value;
  }, [value, mode]);
  useLayoutEffect(() => {
    if (mode === "visual" && visual.current) visual.current.innerHTML = value;
    // nur beim Wechsel der Ansicht
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // Beim Wechsel der Ansicht die Suche in der neuen Ansicht wiederholen.
  useEffect(() => {
    if (query.trim()) find(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  const clearHighlights = () => {
    const api = (CSS as unknown as HighlightApi).highlights;
    api?.delete("find-all");
    api?.delete("find-current");
  };
  useEffect(() => clearHighlights, []);

  const run = (command: string, arg?: string) => {
    visual.current?.focus();
    document.execCommand(command, false, arg);
    if (visual.current) onChange(cleanEditorHtml(visual.current));
  };

  /** Sucht ab Treffer `at` (Reihenfolge im Text) und zeigt ihn an. */
  function find(at: number, text = query) {
    clearHighlights();
    if (!text.trim()) {
      setCount(0);
      setCurrent(0);
      return;
    }
    if (mode === "visual" && visual.current) {
      const ranges = textRanges(visual.current, text);
      setCount(ranges.length);
      if (ranges.length === 0) return;
      const index = ((at % ranges.length) + ranges.length) % ranges.length;
      setCurrent(index);
      const range = ranges[index]!;
      const api = (CSS as unknown as HighlightApi).highlights;
      const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
      if (api && Highlight) {
        api.set("find-all", new Highlight(...ranges));
        api.set("find-current", new Highlight(range));
      }
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      range.startContainer.parentElement?.scrollIntoView({ block: "center" });
    } else if (source.current) {
      const hits = htmlMatches(source.current.value, text);
      setCount(hits.length);
      if (hits.length === 0) return;
      const index = ((at % hits.length) + hits.length) % hits.length;
      setCurrent(index);
      const ta = source.current;
      ta.focus();
      ta.setSelectionRange(hits[index]!, hits[index]! + text.length);
      scrollTextareaTo(ta, hits[index]!);
    }
  }

  function jump(i: number) {
    if (mode === "visual" && visual.current) {
      const target = visual.current.querySelectorAll("h2,h3")[i];
      if (!target) return;
      target.scrollIntoView({ block: "start" });
      const range = document.createRange();
      range.selectNodeContents(target);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
    } else if (source.current) {
      const ta = source.current;
      const re = /<h[23]\b[^>]*>[\s\S]*?<\/h[23]>/gi;
      let match: RegExpExecArray | null = null;
      for (let n = 0; n <= i; n++) match = re.exec(ta.value);
      if (!match) return;
      ta.focus();
      ta.setSelectionRange(match.index, match.index + match[0].length);
      scrollTextareaTo(ta, match.index);
    }
  }

  const tool = (label: string, title: string, onClick: () => void) => (
    <button type="button" className="tool" title={title} aria-label={title} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>{label}</button>
  );

  return (
    <div className="stack">
      <div className="editor-bar">
        <div className="seg" role="group" aria-label="Ansicht">
          <button type="button" className={`seg-btn${mode === "visual" ? " active" : ""}`} onClick={() => setMode("visual")}>Ansicht bearbeiten</button>
          <button type="button" className={`seg-btn${mode === "html" ? " active" : ""}`} onClick={() => setMode("html")}>HTML-Quelltext</button>
        </div>
        <div className="editor-find">
          <input
            type="search"
            value={query}
            placeholder="Textstelle suchen …"
            aria-label="Textstelle suchen"
            onChange={(e) => { setQuery(e.target.value); find(0, e.target.value); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); find(e.shiftKey ? current - 1 : current + 1); } }}
          />
          <span className="muted" aria-live="polite">{query.trim() ? (count > 0 ? `${current + 1} von ${count}` : "nicht gefunden") : ""}</span>
          <button type="button" className="tool" title="Vorheriger Treffer" aria-label="Vorheriger Treffer" onClick={() => find(current - 1)} disabled={count === 0}>‹</button>
          <button type="button" className="tool" title="Nächster Treffer" aria-label="Nächster Treffer" onClick={() => find(current + 1)} disabled={count === 0}>›</button>
        </div>
      </div>

      {mode === "visual" && (
        <div className="editor-tools" role="toolbar" aria-label="Formatierung">
          {tool("F", "Fett (Strg+B)", () => run("bold"))}
          {tool("K", "Kursiv (Strg+I)", () => run("italic"))}
          <span className="tool-sep" />
          {tool("H2", "Zwischenüberschrift", () => run("formatBlock", "h2"))}
          {tool("H3", "Unterüberschrift", () => run("formatBlock", "h3"))}
          {tool("¶", "Normaler Absatz", () => run("formatBlock", "p"))}
          <span className="tool-sep" />
          {tool("• Liste", "Aufzählung", () => run("insertUnorderedList"))}
          {tool("1. Liste", "Nummerierte Liste", () => run("insertOrderedList"))}
          <span className="tool-sep" />
          {tool("Link", "Link setzen", () => { const url = window.prompt("Adresse des Links (https://…)", "https://"); if (url && /^https?:\/\//i.test(url)) run("createLink", url); })}
          {tool("Link weg", "Link entfernen", () => run("unlink"))}
          <span className="tool-sep" />
          {tool("↶", "Rückgängig (Strg+Z)", () => run("undo"))}
          {tool("↷", "Wiederholen (Strg+Y)", () => run("redo"))}
        </div>
      )}

      <div className="editor-layout">
        <div className="editor-main">
          {mode === "visual" ? (
            <div className="editor-page preview">
              {title && <h1 className="editor-title">{title}</h1>}
              <div
                ref={visual}
                className="editor-visual"
                contentEditable
                suppressContentEditableWarning
                spellCheck
                lang="de"
                role="textbox"
                aria-multiline="true"
                aria-label="Beitragstext"
                onFocus={() => document.execCommand("defaultParagraphSeparator", false, "p")}
                onInput={(e) => onChange(cleanEditorHtml(e.currentTarget))}
                onPaste={(e) => {
                  e.preventDefault();
                  document.execCommand("insertText", false, e.clipboardData.getData("text/plain"));
                }}
              />
            </div>
          ) : (
            <textarea ref={source} className="mono editor-source" value={prettyHtml(value)} onChange={(e) => onChange(e.target.value)} aria-label="Beitragstext als HTML" spellCheck={false} />
          )}
          <span className="muted">
            {mode === "visual"
              ? "Du bearbeitest den Text direkt in der Ansicht; Titel und Ergänzungen des Systems (Stand, Disclaimer, Schlussabsatz) stehen am Ende. Eingefügter Text wird ohne Formatierung übernommen."
              : "HTML-Quelltext für Sonderfälle. Mit der Suche oder der Gliederung springst du direkt an die Stelle."}
          </span>
        </div>
        {headings.length > 0 && (
          <nav className="editor-outline" aria-label="Gliederung">
            <strong>Gliederung</strong>
            {headings.map((h, i) => (
              <button key={i} type="button" className={`outline-item lvl-${h.level}`} onClick={() => jump(i)} title={h.text}>{h.text || "(leer)"}</button>
            ))}
          </nav>
        )}
      </div>
    </div>
  );
}
