import { expect, test, vi } from "vitest";
import { fileToItems, InvalidHandleRows } from "../lib/spreadsheet";
import { UPLOAD_CHUNK_SIZE } from "../lib/upload-limits";

vi.mock("read-excel-file/browser", () => ({
  default: async () => [
    { sheet: "Early", data: [["X"], ["alice"], ["bad-name"]] },
    { sheet: "Late", data: [[null], ["@carol"], [null], ["bobby"]] },
  ],
}));

test.each([false, true])("check every row before adding entries (per entry: %s)", async (perEntry) => {
  const upload = (text: string) => fileToItems(new File([text], "list.csv"), "handles", perEntry);
  const mixed = upload("@alice\nbobby\n@carol");
  await expect(mixed).rejects.toBeInstanceOf(InvalidHandleRows);
  await expect(mixed).rejects.toMatchObject({ fileName: "list.csv", sheets: [{ rows: [2] }] });

  const corrected = await upload("X handle\n@alice\nbobby\n@carol\nx.com/Alice");
  expect(corrected).toEqual(perEntry
    ? ["@alice", "@bobby", "@carol", "@alice"]
    : ["@alice", "@bobby", "@carol"]);
  expect(await upload("Alice (@alice),https://x.com/Alice?s=20\n@alice")).toEqual(
    perEntry ? ["@alice", "@alice"] : ["@alice"]
  );
  expect(await upload("Name,Profile URL\nBob,https://x.com/Bob")).toEqual(["@bob"]);
  expect(await upload("Handle,Profile URL\n@bob,https://linkedin.com/in/bob")).toEqual(["@bob"]);
  expect(await upload("Profile URL,Username\nhttps://example.com/bob,bob")).toEqual(["@bob"]);
  expect(await upload("Username,Profile URL\nbob,https://example.org/profile?user=@alice"))
    .toEqual(["@bob"]);
  expect(await upload("Username,Profile URL\nbob,x.com/Bob")).toEqual(["@bob"]);
  expect(await upload("Username,Profile URL\nbob,(https://x.com/Bob)")).toEqual(["@bob"]);
  expect(await upload("Profile URL\n<https://x.com/Bob>")).toEqual(["@bob"]);
  expect(await upload("X Profile URL,Referrer\nx.com/Bob,@other")).toEqual(["@bob"]);
  expect(await upload("X Profile URL,X handle\n,@alice\nx.com/Bob,")).toEqual(["@alice", "@bob"]);
  expect(await upload("X handle,X Profile URL\n@alice,\n,x.com/Bob")).toEqual(["@alice", "@bob"]);
  expect(await upload("Username,Twitter link\nelsewhere,x.com/Bob")).toEqual(["@bob"]);
  expect(await upload("X handle,Username\n@Bob,elsewhere")).toEqual(["@bob"]);
  expect(await upload("Meetup @ Venue,X handle\nMadrid,@bob")).toEqual(["@bob"]);
  expect(await upload("Profile URL (x.com),Referrer (@)\nx.com/Bob,@other")).toEqual(["@bob"]);
  expect(await upload("X handle,Profile URL (x.com)\n,x.com/Bob")).toEqual(["@bob"]);
  expect(await upload("Username,Profile URL (twitter.com)\nother,x.com/Bob")).toEqual(["@bob"]);
  expect(await upload("X handle (@),Referrer (@)\nbob,@other")).toEqual(["@bob"]);
  expect(await upload("X (x.com) handle\nbob")).toEqual(["@bob"]);
  expect(await upload("X handle (@) (x.com)\nbob")).toEqual(["@bob"]);
  expect(await upload("Username,Twitter Username\nelsewhere,bob")).toEqual(["@bob"]);
  expect(await upload("“@Alice”\n@Bob: first\n‘@Carol’")).toEqual(["@alice", "@bob", "@carol"]);
});

test.each([
  ["\r\nName,Twitter\r\nAlice,alice\r\n\r\nBob,bad-name\r\n@carol,\r\nDan,N/A", [5, 6, 7]],
  ["tax,index,name\n100,1,Alice", [1, 2]],
  ["X,@alice\nY,@bob", [1]],
  ["X,(https://x.com/)\nBob,@other", [1]],
  ["X,Alice (https://x.com/)\nBob,@other", [1]],
  ["X handle,Profile URL (x.com)\nbob,x.com/Alice", [2]],
  ["X handle,Profile (x.com) URL (@)\nbob,x.com/Alice", [2]],
  ["handle,Referred by @host\nalice,@other", [1]],
  ["X handle,Referrer (@host)\nalice,@other", [1]],
  ["Name,Profile URL\nBob,bobby", [2]],
  ["Profile URL\nhttps://example.org/profile?user=@alice", [2]],
  ["Username,Profile URL\nother,https://x.com/entrant", [2]],
  ["Username,Profile URL\nbob,(https://x.com/Alice)\ncarol,‘x.com/Dan’", [2, 3]],
  ["Profile URL,Handle\nx.com/Alice,@Bob", [2]],
  ["X Profile URL,Referrer\n,@other\nbobby,@other", [2, 3]],
  ["@alice @bob\n@bad-name\nhttps://x.com/more_than_15_chars", [1, 2, 3]],
  ["@alice\n@D’Angelo\n@D'Angelo", [2, 3]],
  ["https://x.com/,@referrer\ntwitter.com/ @other\nhttps://x.com,@bob", [1, 2, 3]],
  ["Profile URL,Username\nx.com/,bob", [2]],
  ["@alice\nhttps://other.example/@bob\nx.com/i/status/42\n@bob?typo", [2, 3, 4]],
  ["X handle,twitter\nAlice,@alice\nBob,@carol", [3]],
  ["Name,X handle,X Profile URL\nBob,,\nAlice,@alice,x.com/Bob", [2, 3]],
  ["Username,X handle\nelsewhere,\nhello,bad-name", [2, 3]],
  ['Name,handle\n"Alice,\nA.",alice\nBob,bad-name', [3]],
  ["@alice\n".repeat(UPLOAD_CHUNK_SIZE) + "bobby", [UPLOAD_CHUNK_SIZE + 1]],
] as const)("rejects the whole file and reports original row numbers (case %#)", async (text, rows) => {
  const file = new File([text], "list.txt");
  await expect(fileToItems(file, "handles", true)).rejects.toMatchObject({ sheets: [{ rows }] });
});

test("ignores a header and completely blank rows", async () => {
  const file = new File(["\nX handle\n  \n,\n"], "empty.csv");
  expect(await fileToItems(file, "handles")).toEqual([]);
});

test("reports all affected sheets, ignoring blank rows without renumbering", async () => {
  await expect(fileToItems(new File([], "list.xlsx"), "handles")).rejects.toMatchObject({
    sheets: [{ sheet: "Early", rows: [3] }, { sheet: "Late", rows: [4] }],
  });
});
