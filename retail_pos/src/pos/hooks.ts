import { useEffect, useRef, useState } from "preact/hooks";
import type { ShellLine } from "../Shell";

export function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Tracks the line that was added or increased last. `token` changes on every addition. */
export function useLastAdded(lines: ShellLine[]) {
  const previous = useRef(new Map(lines.map(line => [line.id, line.qty])));
  const [last, setLast] = useState({ id: "", token: 0 });
  useEffect(() => {
    const before = previous.current;
    const added = lines.find(line => line.qty > (before.get(line.id) || 0));
    previous.current = new Map(lines.map(line => [line.id, line.qty]));
    if (added) setLast(value => ({ id: added.id, token: value.token + 1 }));
  }, [lines]);
  return last;
}
