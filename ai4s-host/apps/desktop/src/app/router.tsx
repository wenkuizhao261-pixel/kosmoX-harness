import { createBrowserRouter, type RouteObject } from "react-router-dom";
import { AppShell } from "./layout/AppShell";
import { ResearchHome } from "./routes/ResearchHome";
import { ProjectOverviewPage } from "./routes/ProjectOverviewPage";
import { LiveSessionPage } from "./routes/LiveSessionPage";
import { SkillsPage } from "./routes/SkillsPage";
import { NotebooksPage } from "./routes/NotebooksPage";
import { FilesPage } from "./routes/FilesPage";
import { RunsPage } from "./routes/RunsPage";
import { ProjectsPage } from "./routes/ProjectsPage";
import { HistoryPage } from "./routes/HistoryPage";
import { SettingsPage } from "./routes/SettingsPage";
import { NotFound } from "./routes/NotFound";
import { ResourceCanvas } from "@/components/workbench/ResourceCanvas";

export const routes: RouteObject[] = [
  {
    path: "/",
    element: <AppShell />,
    children: [
      { index: true, element: <ResearchHome /> },
      { path: "projects/:projectId", element: <ProjectOverviewPage /> },
      { path: "live", element: <LiveSessionPage /> },
      { path: "live/:sessionId", element: <LiveSessionPage /> },
      { path: "skills", element: <ResourceCanvas key="skills" kind="skills"><SkillsPage /></ResourceCanvas> },
      { path: "notebooks", element: <ResourceCanvas key="notebooks" kind="notebooks"><NotebooksPage /></ResourceCanvas> },
      { path: "files", element: <ResourceCanvas key="files" kind="files"><FilesPage /></ResourceCanvas> },
      { path: "runs", element: <ResourceCanvas key="runs" kind="runs"><RunsPage /></ResourceCanvas> },
      { path: "projects", element: <ResourceCanvas key="projects" kind="projects"><ProjectsPage /></ResourceCanvas> },
      { path: "history", element: <ResourceCanvas key="history" kind="history"><HistoryPage /></ResourceCanvas> },
      { path: "settings", element: <SettingsPage /> },
      { path: "settings/:section", element: <SettingsPage /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
