import { isTauri } from "./tauri";
import { gatewayGet, gatewayPost, isGatewayWeb } from "./webMode";

export type Polarization = "all" | "TE" | "TM";
export type SpectrumMode = "chart" | "table";
export interface SpectrumRef {
  artifact_id: string;
  revision: string;
  representation: string;
  name: string;
}
export interface SpectrumRow {
  harmonic: number;
  frequency: number;
  upper: number;
  lower: number;
  upper_TE: number;
  lower_TE: number;
  upper_TM: number;
  lower_TM: number;
  directionality: number | null;
  directionality_TE: number | null;
  directionality_TM: number | null;
}
export interface SpectrumData extends SpectrumRef {
  project_id: string;
  copy_id: string;
  rows: SpectrumRow[];
  unit: string;
  frequency_unit: string;
  directionality_unit: string;
  selector_schema: string;
  incident: { side: string; polarization: string; harmonic: number; order: number[] };
}

interface Scope { projectId: string; workId: string }
interface SpectrumReceipt {
  work_id: string;
  run_id: string;
  status: string;
  input: { artifact_id: string; revision: string; representation: string; selection: { harmonic: number; polarization: Polarization } };
  result?: { directionality: number | null; upper: number; lower: number };
}

const representation = "floquet.periodic-ports@1";
const selector = "floquet.harmonic@1";
export function spectrumFocus(scope: Scope, source: SpectrumData, harmonic: number, polarization: Polarization) {
  if (source.representation !== representation || source.selector_schema !== selector ||
      source.rows.filter(row => row.harmonic === harmonic).length !== 1)
    throw new Error("Cannot resolve the selected harmonic in this revision");
  return {
    schema: "kosmox.spectrum-focus/1" as const,
    host_project_id: scope.projectId, project_id: source.project_id, copy_id: source.copy_id, work_id: scope.workId,
    artifact_id: source.artifact_id, revision: source.revision,
    representation, selector_schema: selector, harmonic, polarization,
  };
}

async function bridge<T>(scope: Scope, action: string, suffix: string,
                         args: Record<string, unknown> = {}, body?: Record<string, unknown>): Promise<T> {
  if (isGatewayWeb) {
    const path = "/v1/projects/" + encodeURIComponent(scope.projectId) + "/works/" +
      encodeURIComponent(scope.workId) + "/spectra" + suffix;
    const response = body === undefined ? await gatewayGet<T>(path) : await gatewayPost<T>(path, body);
    if (response == null) throw new Error("Spectrum service unavailable");
    return response;
  }
  if (!isTauri) throw new Error("Spectrum service unavailable");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(action, { ...scope, ...args });
}

export function listSpectra(scope: Scope) {
  return bridge<{inputs: SpectrumRef[]; truncated: boolean}>(scope, "project_spectra", "");
}
export function registerSpectrum(scope: Scope, path: string) {
  return bridge<SpectrumRef>(scope, "register_project_spectrum", "", {path}, {path});
}
const subpath = (ref: SpectrumRef) => "/" + encodeURIComponent(ref.artifact_id) + "/" + encodeURIComponent(ref.revision);

export async function inspectSpectrum(scope: Scope, ref: SpectrumRef) {
  const data = await bridge<SpectrumData>(scope, "project_spectrum", subpath(ref),
    { artifactId: ref.artifact_id, revision: ref.revision });
  if (data.artifact_id !== ref.artifact_id || data.revision !== ref.revision ||
      !/^[a-f0-9]{32}$/.test(data.project_id) || !/^[a-f0-9]{32}$/.test(data.copy_id) ||
      data.representation !== representation || data.selector_schema !== selector || !Array.isArray(data.rows) ||
      !data.rows.length || new Set(data.rows.map(row => row.harmonic)).size !== data.rows.length)
    throw new Error("Incompatible spectrum representation");
  return data;
}
export async function runSpectrum(scope: Scope, data: SpectrumData, harmonic: number,
                                  polarization: Polarization, requestId: string) {
  const fixed = spectrumFocus(scope, data, harmonic, polarization);
  const body = { harmonic: fixed.harmonic, polarization: fixed.polarization, requestId };
  const receipt = await bridge<SpectrumReceipt>(scope, "run_project_spectrum", subpath(data) + "/runs",
    {artifactId: fixed.artifact_id, revision: fixed.revision, ...body}, body);
  if (receipt.work_id !== scope.workId || receipt.input?.artifact_id !== fixed.artifact_id ||
      receipt.input.revision !== fixed.revision || receipt.input.representation !== representation ||
      receipt.input.selection?.harmonic !== harmonic || receipt.input.selection.polarization !== polarization)
    throw new Error("The run receipt did not match the selected spectrum");
  return receipt;
}
