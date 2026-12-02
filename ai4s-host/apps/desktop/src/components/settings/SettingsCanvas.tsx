import { useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ArrowUpRight, Cable, ChevronDown, Cpu, GripHorizontal, Layers3, ShieldCheck } from "lucide-react";
import { AtlasCanvas, type AtlasItem } from "@/components/research-canvas/AtlasCanvas";
import canvas from "@/components/research-canvas/AtlasCanvas.module.css";
import sheets from "./CanvasSettings.module.css";
import { visibleSections, type SettingsSection } from "./sections";
import { isGatewayWeb } from "@/lib/webMode";

const groups = [
  { id: "workspace", icon: Layers3, keys: ["general", "appearance", "agents", "memory"], x: 42, y: 106 },
  { id: "connections", icon: Cable, keys: ["network", "connectors", "browser"], x: 375, y: 106 },
  { id: "compute", icon: Cpu, keys: ["computer", "compute", "remote"], x: 42, y: 394 },
  { id: "privacy", icon: ShieldCheck, keys: ["privacy"], x: 375, y: 394 },
] as const;

export function SettingsCanvas() {
  const {t} = useTranslation(["settings", "nav"]);
  const sections = new Map(visibleSections(isGatewayWeb).map(section => [section.key, section]));
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const objects: AtlasItem[] = [];
  for (const group of groups) {
    const keys: SettingsSection[] = group.keys.filter(key => sections.has(key));
    if (!keys.length) continue;
    const label = t(`canvasGroups.${group.id}`);
    objects.push({
      id: group.id, label, x: group.x, y: group.y, w: 304, h: folded.has(group.id) ? 78 : 77 + keys.length * 43,
      body: <article className={sheets.catalogObject} data-settings-object={group.id}>
        <div className={sheets.catalogPaper}>
        <header className={sheets.catalogHead}>
          <span className={sheets.catalogGrip} aria-hidden="true"><GripHorizontal size={14}/></span>
          <h2><group.icon size={15}/>{label}</h2>
          <button type="button" className={sheets.fold} aria-label={label} aria-expanded={!folded.has(group.id)}
            onClick={() => setFolded(prior => {
              const next = new Set(prior);
              if (next.has(group.id)) next.delete(group.id); else next.add(group.id);
              return next;
            })}><ChevronDown size={15}/></button>
        </header>
        {!folded.has(group.id) && <div className={canvas.rows} data-atlas-scroll>{keys.map(key => {
          const {icon: Icon} = sections.get(key)!;
          return <Link to={"/settings/" + key} className={canvas.row} key={key}>
            <Icon size={16}/><strong>{t(`nav.${key}`)}</strong><ArrowUpRight className={canvas.go}/>
          </Link>;
        })}</div>}
        </div>
        <span className={sheets.caption} aria-hidden>{label}</span>
      </article>,
    });
  }
  return <AtlasCanvas boardKey="settings" title={t("nav:sidebar.settings")} items={objects}
    testId="settings-canvas" trail={<Link to="/">{t("nav:items.research")}</Link>}/>;
}
