import { useLayoutEffect, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

export type EnergyBranch = { label: string; watts: number | null };
const number = new Intl.NumberFormat("nl-BE", { maximumFractionDigits: 0 });

/** Extend the packaged viewer's collapsible energy card with the connector's EFM branches. */
export function EnergyBranches({ container, branches }: {
  container: RefObject<HTMLElement>; branches: EnergyBranch[];
}) {
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = container.current;
    if (!root || !branches.length) return;
    const locate = () => setPanel(root.querySelector<HTMLElement>(".hv-flow > div[id]"));
    locate();
    const observer = new MutationObserver(locate);
    observer.observe(root, { subtree: true, childList: true });
    return () => observer.disconnect();
  }, [container, Boolean(branches.length)]);
  if (!panel?.isConnected || !branches.length) return null;
  return createPortal(<dl className="energy-branches" aria-label="Verdeling van het verbruik">
    {branches.map((branch, index) => <div key={index}>
      <dt>{branch.label}</dt><dd>{branch.watts === null ? "—" : number.format(branch.watts) + " W"}</dd>
    </div>)}
  </dl>, panel);
}
