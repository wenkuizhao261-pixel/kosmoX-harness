import { useParams } from "react-router-dom";
import { ResearchAtlas } from "@/components/research-canvas/ResearchAtlas";

export function ProjectOverviewPage() {
  const { projectId } = useParams();
  return <ResearchAtlas key={projectId} projectId={projectId} />;
}
