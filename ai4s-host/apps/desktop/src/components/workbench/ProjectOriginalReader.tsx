import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { projectBoardCall } from "@/lib/projectBoardApi";
import { projectFileMime } from "@/lib/projectBoardMaterial";

type Props = { projectId: string; path: string; revision: string; size: number;
  choose: (selection: Record<string, unknown> | null) => void };
type Original = { url: string; mime: string; text?: string };
const excerptBytes = 32 * 1024;

export function ProjectOriginalReader({ projectId, path, revision, size, choose }: Props) {
  const { t } = useTranslation("session");
  const [original, setOriginal] = useState<Original>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const resource = useRef({ active: true, url: "" });
  useEffect(() => {
    const lifetime = { active: true, url: "" };
    resource.current = lifetime;
    return () => {
      lifetime.active = false;
      if (lifetime.url) URL.revokeObjectURL(lifetime.url);
    };
  }, []);

  async function load() {
    const lifetime = resource.current;
    setLoading(true);
    setError("");
    try {
      const bytes = await projectBoardCall<ArrayBuffer>("canvas_project_material_revision_read", { projectId, path, revision });
      if (!lifetime.active) return;
      if (bytes.byteLength !== size) throw Error(t("workCanvas.changed"));
      const mime = projectFileMime(path);
      lifetime.url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const text = mime.startsWith("text/") ? new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(bytes.byteLength, excerptBytes)), {stream:true}) : undefined;
      setOriginal({ url: lifetime.url, mime, text });
    } catch (reason) {
      if (lifetime.active) setError(String(reason));
    } finally {
      if (lifetime.active) setLoading(false);
    }
  }

  return <>
    <div className="kx-reader-tools kx-original-tools">
      <span>{t("projectCanvas.originalSize", { size: (size / (1024 * 1024)).toFixed(1) })}</span>
      {original ? <a data-project-original-action data-original-name={path} data-testid="project-download-original" href={original.url} download={path.split("/").pop()}>
        {t("projectCanvas.saveOriginal")}
      </a> : <button data-project-original-action data-original-name={path} data-testid="project-read-original" type="button" disabled={loading} onClick={()=>void load()}>
        {t(loading ? "projectCanvas.readingOriginal" : "projectCanvas.readOriginal")}
      </button>}
    </div>
    {error && <span role="alert">{error}</span>}
    {original?.text !== undefined && <>
      <small>{t("projectCanvas.originalExcerpt")}</small>
      <textarea aria-label={path} readOnly value={original.text} onSelect={event=>{
        const {selectionStart:start,selectionEnd:end,value}=event.currentTarget;
        choose(start===end ? null : {kind:"code-range",start,end,text:value.slice(start,end)});
      }}/>
    </>}
    {original?.mime.startsWith("image/") && <img className="kx-original-image" src={original.url} alt={path}/>}
    {original?.mime==="application/pdf" && <object className="kx-original-pdf" type={original.mime} data={original.url} aria-label={path}/>}
  </>;
}
