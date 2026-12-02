import { useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { useSettingsOrigin } from "@/lib/settingsOrigin";
import { useCompactWidth } from "@/lib/useCompactWidth";
import { isGatewayWeb } from "@/lib/webMode";
import { resolveSection, visibleSections } from "./sections";
import css from "./CanvasSettings.module.css";

const groups = [
  { id: "workspace", keys: ["general", "appearance", "agents", "memory"] },
  { id: "connections", keys: ["network", "connectors", "browser"] },
  { id: "compute", keys: ["computer", "compute", "remote"] },
  { id: "privacy", keys: ["privacy"] },
] as const;

export function SettingsCanvas({ section, children }: { section?: string; children: ReactNode }) {
  const { t } = useTranslation(["settings", "nav"]);
  const surface = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const compact = useCompactWidth(surface, 720);
  const detail = Boolean(section);
  const active = resolveSection(section);
  const origin = useSettingsOrigin();
  const sections = visibleSections(isGatewayWeb);
  const previous = useRef(section);

  // On small screens a category replaces the list. Keep keyboard focus in view.
  useLayoutEffect(() => {
    if (previous.current !== section && compact) {
      if (section) content.current?.focus({ preventScroll: true });
      else surface.current?.querySelector<HTMLAnchorElement>(`a[href="/settings/${resolveSection(previous.current)}"]`)?.focus();
    }
    previous.current = section;
  }, [compact, section]);

  const back = <Link className={css.back} data-testid="settings-return" to={origin} state={origin.state}><ArrowLeft size={15} aria-hidden />{t("nav.back")}</Link>;
  return (
    <div ref={surface} className={css.layout} data-testid="settings-canvas" data-compact={compact}>
      {(!compact || !detail) && (
        <nav className={css.rail} aria-label={t("nav:sidebar.settings")} data-testid="settings-categories">
          {back}
          <h2 className={css.railTitle}>{t("nav:sidebar.settings")}</h2>
          {groups.map(group => {
            const entries = sections.filter(s => (group.keys as readonly string[]).includes(s.key));
            if (!entries.length) return null;
            return (
              <div className={css.group} key={group.id}>
                <p className={css.groupTitle}>{t(`canvasGroups.${group.id}`)}</p>
                {entries.map(({key, icon: Icon}) => {
                  const current = (!compact || detail) && active === key ? "page" : undefined;
                  return <Link key={key} className={css.category} to={"/settings/" + key} state={{settingsOrigin:origin}} aria-current={current}>
                    <Icon size={17} aria-hidden /><span>{t(`nav.${key}`)}</span>
                    <ChevronRight className={css.chevron} size={14} aria-hidden />
                  </Link>;
                })}
              </div>
            );
          })}
        </nav>
      )}
      {(!compact || detail) && (
        <div ref={content} className={css.readingPane} tabIndex={-1}>
          {compact && detail && back}
          {children}
        </div>
      )}
    </div>
  );
}
