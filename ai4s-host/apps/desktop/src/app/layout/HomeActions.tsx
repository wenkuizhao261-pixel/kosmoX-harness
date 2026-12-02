import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { BookOpen, Boxes, EllipsisVertical, Files, Folders, History, Play, Command, Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { isGatewayWeb } from "@/lib/webMode";
import css from "./HomeChrome.module.css";

const resources = [
  {path:"/projects", label:"items.projects", icon:Folders},
  {path:"/history", label:"history.heading", icon:History},
  {path:"/files", label:"items.files", icon:Files},
  {path:"/notebooks", label:"items.notebooks", icon:BookOpen},
  {path:"/runs", label:"items.runs", icon:Play},
  {path:"/skills", label:"items.skills", icon:Boxes},
] as const;

export function HomeActions({quickActions, settingsCurrent}: {quickActions:()=>void; settingsCurrent:boolean}) {
  const {t} = useTranslation("nav");
  const current = settingsCurrent ? "page" : undefined;
  return <nav className={css.actionGroup} aria-label={t("canvasShell.navigation")} data-testid="canvas-shell-tools">
    <button type="button" data-testid="quick-actions-toggle" onClick={quickActions} title={t("commandPalette.ariaLabel")} aria-label={t("commandPalette.ariaLabel")}><Command size={17}/></button>
    <Link to="/settings" title={t("sidebar.settings")} aria-label={t("sidebar.settings")} aria-current={current} data-testid="home-settings-link"><Settings size={17}/></Link>
    <Dropdown.Root>
      <Dropdown.Trigger asChild>
        <button type="button" aria-label={t("projects.more")} title={t("projects.more")} data-testid="home-more-menu"><EllipsisVertical size={18}/></button>
      </Dropdown.Trigger>
      <Dropdown.Portal><Dropdown.Content className={css.menu} align="end" sideOffset={6}>
        {resources.filter(item=>!(isGatewayWeb && item.path==="/notebooks")).map(({path,label,icon:Icon})=>
          <Dropdown.Item asChild key={path}><Link to={path}><Icon size={15}/>{t(label)}</Link></Dropdown.Item>
        )}
        <Dropdown.Separator className={css.menuSep}/>
        <Dropdown.Item asChild><Link to="/settings"><Settings size={15}/>{t("sidebar.settings")}</Link></Dropdown.Item>
      </Dropdown.Content></Dropdown.Portal>
    </Dropdown.Root>
  </nav>;
}
