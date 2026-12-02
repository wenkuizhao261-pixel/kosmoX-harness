import { isTauri } from "./tauri";
import { gatewayGet, gatewayPost, gatewayOrigin, gatewayToken, isGatewayWeb } from "./webMode";

/** Project scope comes exclusively from the open route. Native and remote use the same store. */
export async function projectBoardCall<T>(command: string, args: Record<string, unknown>): Promise<T> {
  if (isTauri) {
    const {invoke} = await import("@tauri-apps/api/core");
    if (command === "canvas_project_material_import") {
      if (!(args.bytes instanceof ArrayBuffer)) throw Error("Expected binary material.");
      return invoke<T>("canvas_project_material_upload", args.bytes, {headers:{
        "x-kosmox-project":String(args.projectId), "x-kosmox-name":encodeURIComponent(String(args.name)),
      }});
    }
    return invoke<T>(command, args);
  }
  if (!isGatewayWeb || typeof args.projectId !== "string") throw new Error("Project board unavailable.");
  const base = "/v1/projects/" + encodeURIComponent(args.projectId) + "/canvas/";
  const query = new URLSearchParams();
  for (const key of ["pageId", "path", "revision", "name"]) {
    if (args[key] != null) query.set(key, String(args[key]));
  }
  const url = (suffix: string) => base + suffix + "?" + query;
  switch (command) {
    case "project_canvas_create_work": return await gatewayPost<T>(base + "work", {title:args.title}) as T;
    case "canvas_project_identity": return await gatewayGet<T>(base + "identity") as T;
    case "canvas_project_page_list": return await gatewayGet<T>(base + "pages") as T;
    case "canvas_project_page_load": return await gatewayGet<T>(url("page")) as T;
    case "canvas_project_material_register": return await gatewayPost<T>(url("register"), {}) as T;
    case "canvas_project_material_list": return await gatewayGet<T>(base + "files") as T;
    case "canvas_project_page_save": return await gatewayPost<T>(url("page"), {
      expectedRevision:args.expectedRevision, document:args.document, requestId:args.requestId,
    }) as T;
    case "canvas_project_material_read":
    case "canvas_project_material_revision_read":
    case "canvas_project_material_import": {
      const importing = command === "canvas_project_material_import";
      const token = gatewayToken();
      const res = await fetch(gatewayOrigin() + url(importing ? "import" : "material"), {
        method: importing ? "POST" : "GET",
        headers: token ? { Authorization:"Bearer " + token } : {},
        body: importing ? args.bytes as ArrayBuffer : undefined,
      });
      if (!res.ok) throw new Error((await res.json().catch(()=>({}))).error || "Project material unavailable.");
      return (importing ? await res.json() : await res.arrayBuffer()) as T;
    }
    default: throw new Error("This project board operation is unavailable.");
  }
}
