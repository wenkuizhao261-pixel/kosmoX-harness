import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Command } from "cmdk";
import { useNavigate } from "react-router-dom";
import {
  FileSearch,
  Moon,
  NotebookPen,
  PackagePlus,
  Plus,
  Settings,
  ShieldCheck,
} from "lucide-react";
import { useUiStore } from "@/lib/store";
import { openDraftScreen, useRuntimeStore } from "@/lib/runtime";
import { DEFAULT_PROJECT } from "@/lib/layout";
import { useIsMobile } from "@/lib/useIsMobile";
import { useSettingsOrigin } from "@/lib/settingsOrigin";

interface Action {
  id: string;
  label: string;
  icon: React.ReactNode;
  run: () => void;
}

type Workflow = "analyze" | "audit";

export function CommandPalette() {
  const { t } = useTranslation("nav");
  const open = useUiStore((s) => s.paletteOpen);
  const setOpen = useUiStore((s) => s.setPaletteOpen);
  const toggleTheme = useUiStore((s) => s.toggleTheme);
  const navigate = useNavigate();
  const origin = useSettingsOrigin();
  const readOnly = useRuntimeStore(s => s.webReadOnly);
  // A phone shows one pane, so there is no Screen to open.
  const newPaneAllowed = !useIsMobile();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === "k" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen(!useUiStore.getState().paletteOpen);
      }
      // Consume Esc only when the palette is open — a marked-handled Esc must
      // not also interrupt a running agent turn (LiveSessionPage listens too).
      if (e.key === "Escape" && useUiStore.getState().paletteOpen) {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const close = () => setOpen(false);

  function runWorkflow(workflow: Workflow) {
    close();
    if (readOnly) return;
    if (/^\/projects\/[^/]+\/?$/.test(origin.pathname)) {
      const query = new URLSearchParams(origin.search);
      query.set("compose", workflow);
      navigate({pathname:origin.pathname, search:query.toString(), hash:origin.hash}, {state:origin.state});
      return;
    }
    if (/^\/live(?:\/|$)/.test(origin.pathname)) {
      navigate({pathname:origin.pathname, search:origin.search, hash:origin.hash}, {state:origin.state});
    } else {
      openDraftScreen(DEFAULT_PROJECT);
      useRuntimeStore.getState().startDraft();
      navigate("/live");
    }
    useUiStore.getState().setComposerDraft(t(workflow==="audit" ? "commandPalette.prompts.audit" : "commandPalette.prompts.analyze"));
  }

  const actions: Action[] = [
    { id: "new", label: t("commandPalette.actions.newSession"), icon: <Plus size={16} />, run: () => { if (newPaneAllowed) openDraftScreen(DEFAULT_PROJECT); useRuntimeStore.getState().startDraft(); navigate("/live"); close(); } },
    { id: "analyze", label: t("commandPalette.actions.analyzeData"), icon: <FileSearch size={16} />, run: () => void runWorkflow("analyze") },
    { id: "review", label: t("commandPalette.actions.auditReport"), icon: <ShieldCheck size={16} />, run: () => void runWorkflow("audit") },
    { id: "notebooks", label: t("commandPalette.actions.openNotebooks"), icon: <NotebookPen size={16} />, run: () => { navigate("/notebooks"); close(); } },
    { id: "skills", label: t("commandPalette.actions.manageSkills"), icon: <PackagePlus size={16} />, run: () => { navigate("/skills"); close(); } },
    { id: "settings", label: t("commandPalette.actions.openSettings"), icon: <Settings size={16} />, run: () => { navigate("/settings"); close(); } },
    { id: "theme", label: t("commandPalette.actions.toggleTheme"), icon: <Moon size={16} />, run: () => { toggleTheme(); close(); } },
  ];

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/20 pt-[16vh]"
      onClick={close}
    >
      <div onClick={(e) => e.stopPropagation()} className="w-full max-w-lg">
        <Command
          label={t("commandPalette.ariaLabel")}
          className="overflow-hidden rounded-card border border-border bg-surface shadow-pop"
        >
          <Command.Input
            autoFocus
            placeholder={t("commandPalette.placeholder")}
            className="w-full border-b border-border bg-transparent px-4 py-3 text-sm text-text outline-none placeholder:text-muted"
          />
          <Command.List className="max-h-80 overflow-y-auto p-2">
            <Command.Empty className="px-3 py-6 text-center text-sm text-muted">
              {t("commandPalette.noResults")}
            </Command.Empty>
            {actions.filter(a => !readOnly || !["new","analyze","review"].includes(a.id)).map((a) => (
              <Command.Item
                key={a.id}
                value={a.label}
                onSelect={a.run}
                className="flex cursor-pointer items-center gap-3 rounded-input px-3 py-2 text-sm text-text data-[selected=true]:bg-surface-2"
              >
                <span className="text-muted">{a.icon}</span>
                {a.label}
              </Command.Item>
            ))}
          </Command.List>
        </Command>
      </div>
    </div>
  );
}
