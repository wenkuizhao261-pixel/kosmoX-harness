import { describe, it, expect } from "vitest";
import ExcelJS from "exceljs";
import { delimitedSheet, materialSheets } from "./boardTable";
import { mergeCaptured } from "./canvasContext";
describe("board readers", () => {
  it("locates the sixteenth column beyond 1,200 logical rows, including quoted newlines", () => {
    const table = Array.from({ length: 1240 }, (_, i) =>
      Array.from({ length: 16 }, (_, j) =>
        i === 3 && j === 1 ? '"a,\n""b"""' : i + ":" + j,
      ).join(","),
    ).join("\r\n");
    const sheet = delimitedSheet("\ufeff" + table, ",");
    expect([
      sheet.rows,
      sheet.columns,
      sheet.cell(3, 1),
      sheet.cell(1239, 15),
    ]).toEqual([1240, 16, 'a,\n"b"', "1239:15"]);
  });
  it("preserves the selected worksheet and its original coordinates", async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet("first").getCell("P1234").value = 12;
    wb.addWorksheet("second").getCell("P1234").value = 42;
    const b = await wb.xlsx.writeBuffer();
    const sheets = await materialSheets(
      new Uint8Array(b).buffer,
      "measurements.xlsx",
    );
    expect(
      sheets.map((s) => [s.name, s.rows, s.columns, s.cell(1233, 15)]),
    ).toEqual([
      ["first", 1234, 16, "12"],
      ["second", 1234, 16, "42"],
    ]);
  });
  it("collects an identical local range and an annotated edge once", () => {
    const ref = {
      nodeId: "table",
      material: { revision: "a" },
      selector: { kind: "table-cell", row: 1, column: 2, text: "v" },
    };
    const one = { refs: [ref], edges: [{ id: "line" }] };
    const repeated = mergeCaptured(one, {
      refs: [
        {
          ...ref,
          selector: {
            text: "displayed",
            column: 2,
            kind: "table-cell",
            row: 1,
          },
        },
      ],
      edges: one.edges,
    });
    expect(repeated.refs).toHaveLength(1);
    expect(repeated.edges).toHaveLength(1);
    expect(
      mergeCaptured(repeated, {
        refs: [{ ...ref, selector: { ...ref.selector, row: 2 } }],
        edges: [],
      }).refs,
    ).toHaveLength(2);
  });
});
