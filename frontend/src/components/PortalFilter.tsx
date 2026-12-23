import { PortalSummary } from "@/lib/api";

interface Props {
  portals: PortalSummary[];
  selected: string[];
  onChange: (keys: string[]) => void;
}

export default function PortalFilter({ portals, selected, onChange }: Props) {
  function toggle(key: string) {
    onChange(selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]);
  }

  return (
    <fieldset>
      <legend>Portals{selected.length > 0 && ` (${selected.length} chosen)`}</legend>
      <div className="portal-options">
        {portals.map((p) => (
          <label className="option" key={p.key}>
            <input type="checkbox" checked={selected.includes(p.key)} onChange={() => toggle(p.key)} />
            {p.name.replace(/\s*(eProcurement|e-Procurement)( Portal)?/i, "")}
            <small>{p.tenderCount.toLocaleString("en-IN")}</small>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
