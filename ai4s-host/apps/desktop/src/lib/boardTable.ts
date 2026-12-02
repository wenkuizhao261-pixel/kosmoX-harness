export interface BoardSheet {
  name: string;
  rows: number;
  columns: number;
  cell: (row: number, column: number) => string;
}

// Keep only CSV row offsets until a row enters the visible viewport.
export function delimitedSheet(text: string, delimiter: string): BoardSheet {
  const starts = [text.charCodeAt(0) === 0xfeff ? 1 : 0];
  let quoted = false,
    columns = 1,
    width = 1;
  for (let i = starts[0]; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && c === delimiter) width++;
    else if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      columns = Math.max(columns, width);
      width = 1;
      if (i + 1 < text.length) starts.push(i + 1);
    }
  }
  if (quoted) throw Error("Unclosed quote in delimited file.");
  columns = Math.max(columns, width);
  const cache = new Map<number, string[]>();
  function rowAt(row: number) {
    const cached = cache.get(row);
    if (cached) return cached;
    const values: string[] = [];
    let value = "",
      inside = false;
    const end = starts[row + 1] ?? text.length;
    for (let i = starts[row]; i < end; i++) {
      const c = text[i];
      if (c === '"') {
        if (inside && text[i + 1] === '"') {
          value += '"';
          i++;
        } else inside = !inside;
      } else if (!inside && c === delimiter) {
        values.push(value);
        value = "";
      } else if (!inside && (c === "\r" || c === "\n")) break;
      else value += c;
    }
    values.push(value);
    if (cache.size >= 64) cache.delete(cache.keys().next().value!);
    cache.set(row, values);
    return values;
  }
  return {
    name: "",
    rows: starts.length,
    columns,
    cell: (r, c) => rowAt(r)[c] ?? "",
  };
}

export async function materialSheets(
  bytes: ArrayBuffer,
  path: string,
): Promise<BoardSheet[]> {
  if (!/\.xlsx$/i.test(path))
    return [
      delimitedSheet(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        /\.tsv$/i.test(path) ? "\t" : ",",
      ),
    ];
  const [{ default: ExcelJS }, { normalizeXlsxForPreview }] = await Promise.all(
    [import("exceljs"), import("./xlsx")],
  );
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await normalizeXlsxForPreview(bytes));
  return book.worksheets.map((sheet) => ({
    name: sheet.name,
    rows: Math.max(1, sheet.rowCount),
    columns: Math.max(1, sheet.columnCount),
    cell: (r: number, c: number) =>
      sheet.findRow(r + 1)?.findCell(c + 1)?.text ?? "",
  }));
}
