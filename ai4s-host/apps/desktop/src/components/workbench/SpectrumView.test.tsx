import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { SpectrumView } from "./SpectrumView";
import type { Polarization, SpectrumData } from "@/lib/kosmoxSpectrum";

const data: SpectrumData = {
  name: "Example", artifact_id: "a".repeat(64), revision: "b".repeat(64),
  project_id: "c".repeat(32), copy_id: "d".repeat(32),
  representation: "floquet.periodic-ports@1", selector_schema: "floquet.harmonic@1",
  incident: { side: "upper", polarization: "TE", harmonic: 0, order: [0, 0] },
  unit: "fraction of incident power", frequency_unit: "omega*a/c", directionality_unit: "1",
  rows: [
    { harmonic: 1, frequency: 1.2, upper: 3e-5, lower: 2e-5, directionality: .2,
      upper_TE: 3e-5, lower_TE: 2e-5, directionality_TE: .2, upper_TM: 0, lower_TM: 0, directionality_TM: null },
    { harmonic: -1, frequency: .8, upper: .5, lower: .5, directionality: 0,
      upper_TE: .4, lower_TE: .1, directionality_TE: .6, upper_TM: .1, lower_TM: .4, directionality_TM: -.6 },
  ],
};

it("keeps chart and table on the same harmonic after sorting, including zero-power polarization", async () => {
  const user = userEvent.setup();
  const run = vi.fn();
  const discuss = vi.fn();
  function Comparison() {
    const [harmonic, setHarmonic] = useState<number | null>(null);
    const [polarization, setPolarization] = useState<Polarization>("all");
    const props = { data, harmonic, polarization, onSelect:setHarmonic, onPolarization:setPolarization,
      onCompare:vi.fn(), onDiscuss:()=>discuss(harmonic, polarization), onRun:()=>run(harmonic, polarization) };
    return <><SpectrumView mode="chart" {...props}/><SpectrumView mode="table" {...props}/></>;
  }
  render(<Comparison/>);
  const chart = within(screen.getByRole("region", { name: "Power by harmonic" }));
  const tableView = within(screen.getByRole("region", { name: "Harmonic table" }));
  const table = within(tableView.getByRole("table"));
  expect(chart.getByRole("button", {name: "Calculate directionality"})).toBeDisabled();
  await user.click(table.getByRole("button", { name: "Upper side" }));
  expect(within(table.getAllByRole("row")[1]).getByRole("button", { name: "Harmonic +1" })).toBeVisible();
  await user.click(table.getByRole("button", { name: "Harmonic +1" }));
  expect(chart.getByRole("button", { name: "Harmonic +1" })).toHaveAttribute("aria-pressed", "true");
  await user.selectOptions(chart.getByRole("combobox"), "TM");
  expect(tableView.getByRole("combobox")).toHaveValue("TM");
  expect(within(table.getAllByRole("row")[1]).getByText("Undefined (zero total power)")).toBeVisible();
  expect(run).not.toHaveBeenCalled();
  expect(discuss).not.toHaveBeenCalled();
  await user.click(tableView.getByRole("button", {name: "Add selection to chat"}));
  expect(discuss).toHaveBeenCalledWith(1, "TM");
  chart.getByRole("button", { name: "Harmonic -1" }).focus();
  await user.keyboard("{Enter}");
  expect(table.getByRole("button", { name: "Harmonic -1" })).toHaveAttribute("aria-pressed", "true");
  await user.click(chart.getByRole("button", {name: "Calculate directionality"}));
  expect(run).toHaveBeenCalledWith(-1, "TM");
});
