import type { SelectedExcerpt } from "../shared/contracts";

type TextAnchor = NonNullable<SelectedExcerpt["anchor"]>;
type Span = { start: number; end: number };

// Markdown blocks, soft wraps and invisible separators can differ between
// Selection.toString() and concatenated DOM text nodes. Keep UTF-16 offsets.
const gaps = /[\s\u200B-\u200D\u2060]+/g;
const compact = (text: string) => text.replace(gaps, "");
const flank = 16;

export function makeTextAnchor(
  messageId: string | undefined,
  raw: string,
  start: number,
  end: number,
): TextAnchor {
  const left = compact(raw.slice(0, start));
  const selected = compact(raw.slice(start, end));
  const right = compact(raw.slice(end));
  let occurrence = 0;
  if (selected) {
    // Count overlapping occurrences too, e.g. the second "ana" in "banana".
    const throughEnd = left + selected;
    let index = throughEnd.indexOf(selected);
    while (index >= 0 && index < left.length) {
      occurrence++;
      index = throughEnd.indexOf(selected, index + 1);
    }
  }
  return {
    messageId,
    before: left.slice(-flank).replace(/^[\uDC00-\uDFFF]/, ""),
    after: right.slice(0, flank).replace(/[\uD800-\uDBFF]$/, ""),
    occurrence,
  };
}

/** Pass a single message, scoped by anchor.messageId when available. */
export function findTextAnchor(raw: string, excerpt: SelectedExcerpt): Span | null {
  const { anchor } = excerpt;
  const text = compact(raw);
  let needle = compact(excerpt.text);
  if (!needle) return null;
  let first = text.indexOf(needle);
  // A literal ellipsis wins over a shortened metadata preview.
  const shortened = first < 0 && needle.endsWith("…");
  if (shortened) {
    needle = needle.slice(0, -1);
    if (needle.length < 2) return null;
    first = text.indexOf(needle);
  }
  if (first < 0) return null;

  const before = compact(anchor?.before ?? "");
  const after = shortened ? "" : compact(anchor?.after ?? "");
  let best = -1;
  let winner = -1;
  let ordinal = 0;
  for (let i = first; i >= 0; i = text.indexOf(needle, i + 1), ordinal++) {
    const matchesLeft = before && text.endsWith(before, i);
    const matchesRight = after && text.startsWith(after, i + needle.length);
    // Context survives inserted copies before the original. Never let an
    // old ordinal alone redirect a link after both neighbours have changed.
    if ((before || after) && !matchesLeft && !matchesRight) continue;
    const score = (matchesLeft ? 2 : 0) + (matchesRight ? 2 : 0)
      + (anchor?.occurrence === ordinal && !shortened ? 1 : 0);
    if (score > best) {
      best = score;
      winner = i;
    } else if (score === best) {
      winner = -1;
    }
  }
  if (winner < 0 || (!before && !after && !shortened && (anchor?.occurrence ?? 0) >= ordinal)) {
    return null;
  }

  // Map only the chosen match back, without an offset array per message.
  let start = winner;
  let end = start + needle.length;
  for (const gap of raw.matchAll(gaps)) {
    if (gap.index! >= end) break;
    if (gap.index! <= start) start += gap[0].length;
    end += gap[0].length;
  }
  return { start, end };
}
