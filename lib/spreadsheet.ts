import { normalizeXHandle } from "@/lib/attendee-identity";

export type ImportKind = "emails" | "handles" | "codes";

function hasData(row: string[]) {
  return row.some((cell) => cell.trim() !== "");
}

// Minimal RFC 4180-style CSV parser (quoted fields, escaped quotes, CRLF).
export function parseCsv(text: string, keepBlankRows = false): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  rows.push(row);
  return keepBlankRows ? rows : rows.filter(hasData);
}

// Wrapping punctuation ("(a@b.c)", "[a@b.c]", "<a@b.c>") is not part of the
// address; a trailing period from running text is stripped below.
const EMAIL_RE = /[^\s@,;<>"'()[\]{}]+@[^\s@,;<>"'()[\]{}]+\.[^\s@,;<>"'()[\]{}]+/g;

// Scan every cell for email-shaped values, so any column layout works
// (headers, extra columns, "Name <email@x.com>" cells, or several
// addresses in one cell).
export function extractEmails(rows: string[][], keepDuplicates = false): string[] {
  const emails: string[] = [];
  for (const row of rows) {
    // One spreadsheet row is one entry, even with a confirmation column.
    const inRow = new Set<string>();
    for (const cell of row) {
      for (const match of cell.matchAll(EMAIL_RE)) {
        const email = match[0].toLowerCase().replace(/\.+$/, "");
        if (!email.includes(".", email.indexOf("@"))) continue;
        inRow.add(email);
      }
    }
    for (const email of inRow) emails.push(email);
  }
  return keepDuplicates ? emails : [...new Set(emails)];
}

const HANDLE_HEADER_RE =
  /^(?:x|twitter|(?:(?:x|twitter)[\s_-]*)?(?:handles?|usernames?))$/i;
const PROFILE_HEADER_RE =
  /^(?:(?:x|twitter)[\s_-]+(?:profile[\s_-]+)?|profile[\s_-]+)(?:urls?|links?)$/i;
// Keep the full candidate, including an empty profile path, for validation.
// A standalone "@" in prose isn't a mention.
const HANDLE_TOKEN_RE =
  /(?<![\w.@/-])(?:(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com(?=[/?#\s,;)\]}>]|$)|@(?=\S))[^\s,;()[\]{}<>]*/gi;
const PROFILE_RE =
  /^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/[^/?#\s]+\/?(?:[?#]\S*)?$/i;

function spreadsheetHandle(value: string) {
  // normalizeXHandle strips paths and queries. Don't turn "N/A" into "@n".
  if (/[/?#]/.test(value) && !PROFILE_RE.test(value.trim())) return null;
  return normalizeXHandle(value);
}

type HandleColumn = { index: number; profile: boolean; explicit: boolean };

function headerLabel(cell: string) {
  const text = cell.trim();
  const hint = text.match(/^([^()]+)\(\s*(@|(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/?)\s*\)$/i);
  if (!hint) return text;
  const label = hint[1].trim();
  if (hint[2] === "@") return label;
  // Only a recognized column label can turn an empty profile into a hint.
  if (!HANDLE_HEADER_RE.test(label) && !PROFILE_HEADER_RE.test(label)) return text;
  return /^(?:x|twitter)/i.test(label) ? label : `X ${label}`;
}

function handleColumns(header: string[]) {
  const columns: HandleColumn[] = [];
  for (const [index, label] of header.entries()) {
    const profile = PROFILE_HEADER_RE.test(label);
    if (!profile && !HANDLE_HEADER_RE.test(label)) continue;
    columns.push({ index, profile, explicit: /^(?:x|twitter)/i.test(label) });
  }
  // A generic Username may belong to another service when X is named explicitly.
  const explicit = columns.filter((column) => column.explicit);
  return explicit.length ? explicit : columns;
}

function profileText(value: string) {
  const wrappers = ["()", "[]", "<>", "{}", '""', "''", "“”", "‘’"];
  while (value.length >= 2 && wrappers.includes(value[0] + value.at(-1))) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function handlesInRow(row: string[], columns: HandleColumn[]): string[] {
  if (columns.length) {
    let declared: string | undefined;
    for (const { index, profile, explicit } of columns) {
      const cell = row[index]?.trim();
      if (!cell) continue;
      const value = profile ? profileText(cell) : cell;
      // A mention in another site's query string doesn't make it an X profile.
      if (profile && !explicit && value.search(HANDLE_TOKEN_RE) !== 0) continue;
      if (profile && !value.startsWith("@") && !PROFILE_RE.test(value)) return [];
      const handle = spreadsheetHandle(value);
      if (!handle || (declared && declared !== handle)) return [];
      declared = handle;
    }
    return declared ? [declared] : [];
  }
  const inRow = new Set<string>();
  for (const cell of row) {
    let found: string | undefined;
    for (const [token] of cell.matchAll(HANDLE_TOKEN_RE)) {
      const handle = spreadsheetHandle(token.replace(/[.!?:"'“”‘’]+$/, ""));
      if (!handle || (found && found !== handle)) return [];
      found = handle;
    }
    if (found) inRow.add(found);
  }
  return [...inRow];
}

// Only a declared handle column allows bare usernames. In profile columns
// and headerless files, look for explicit mentions or profile links.
export function extractXHandles(
  rows: string[][],
  keepDuplicates = false,
  onInvalidRow?: (row: number) => void
): string[] {
  const handles: string[] = [];
  const first = rows.findIndex(hasData);
  if (first === -1) return [];
  const header = rows[first].map(headerLabel);
  const columns = handleColumns(header);
  // A row like "X,@alice" could be data. Never silently discard it as a header.
  if (columns.length && header.some((cell) => cell.match(HANDLE_TOKEN_RE))) {
    onInvalidRow?.(first + 1);
  }
  const start = columns.length ? first + 1 : first;
  for (let i = start; i < rows.length; i++) {
    if (!hasData(rows[i])) continue;
    const inRow = handlesInRow(rows[i], columns);
    if (!inRow.length) onInvalidRow?.(i + 1);
    for (const handle of inRow) handles.push(handle);
  }
  return keepDuplicates ? handles : [...new Set(handles)];
}

type SheetIssues = { sheet?: string; rows: number[] };

export class InvalidHandleRows extends Error {
  constructor(
    readonly fileName: string,
    readonly sheets: SheetIssues[]
  ) {
    super("Missing, invalid or ambiguous X handles");
  }
}

// Prefer a column whose header is named like "code"; otherwise use the first
// column. Single-column files without a header keep every row.
export function extractCodes(rows: string[][]): string[] {
  if (rows.length === 0) return [];
  const headerIndex = rows[0].findIndex((cell) =>
    /^[\w\s]*codes?$/i.test(cell.trim())
  );
  const dataRows = headerIndex === -1 ? rows : rows.slice(1);
  const colIndex = headerIndex === -1 ? 0 : headerIndex;
  const seen = new Set<string>();
  const codes: string[] = [];
  for (const row of dataRows) {
    const code = (row[colIndex] ?? "").trim();
    if (code && !seen.has(code)) {
      seen.add(code);
      codes.push(code);
    }
  }
  return codes;
}

function isXlsx(file: File): boolean {
  return (
    /\.xlsx$/i.test(file.name) ||
    file.type ===
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  );
}

type SheetCell = string | number | boolean | Date | null;

function toStringRows(data: SheetCell[][], keepBlankRows = false): string[][] {
  return data
    .map((row) =>
      row.map((cell) => {
        if (cell == null) return "";
        if (cell instanceof Date) return cell.toISOString();
        if (typeof cell === "number" && Number.isInteger(cell))
          return cell.toFixed(0);
        return String(cell).trim();
      })
    )
    .filter((row) => keepBlankRows || hasData(row));
}

// Parse an uploaded CSV/TXT/XLSX file into emails, X handles or codes. For
// XLSX, emails and handles are scanned across every sheet; codes come from a
// sheet named like "codes" if one exists, otherwise the first sheet.
export async function fileToItems(
  file: File,
  kind: ImportKind,
  keepDuplicates = false
): Promise<string[]> {
  const issues: SheetIssues[] = [];
  function extractAttendees(rows: string[][], sheet?: string) {
    if (kind === "emails") return extractEmails(rows, true);
    const invalid: number[] = [];
    const handles = extractXHandles(rows, true, (row) => invalid.push(row));
    if (invalid.length) issues.push({ sheet, rows: invalid });
    return handles;
  }
  let attendees: string[];
  if (!isXlsx(file)) {
    const rows = parseCsv(await file.text(), kind === "handles");
    if (kind === "codes") return extractCodes(rows);
    attendees = extractAttendees(rows);
  } else {
    const { default: readXlsxFile } = await import("read-excel-file/browser");
    const sheets = await readXlsxFile(file);
    if (kind === "codes") {
      const codeSheet = sheets.find((sheet) => /codes?/i.test(sheet.sheet)) ?? sheets[0];
      return codeSheet ? extractCodes(toStringRows(codeSheet.data as SheetCell[][])) : [];
    }
    attendees = sheets.flatMap(({ sheet, data }) =>
      extractAttendees(toStringRows(data as SheetCell[][], kind === "handles"), sheet)
    );
  }
  // Reject the entire file before the first chunk. Retrying a partial import
  // would award extra entries in per-entry mode.
  if (issues.length) throw new InvalidHandleRows(file.name, issues);
  return keepDuplicates ? attendees : [...new Set(attendees)];
}
