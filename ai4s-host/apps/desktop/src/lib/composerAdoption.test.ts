import { expect, it, vi } from "vitest";
import { adoptionStatement, prepareComposerAdoption } from "./composerAdoption";
import { loadProjectResearch, sessionWorks } from "./kosmoxResearch";
import { adoptChange } from "./changeSource";
vi.mock("./kosmoxResearch", () => ({ sessionWorks: vi.fn(), loadProjectResearch: vi.fn() }));
vi.mock("./changeSource", () => ({ adoptChange: vi.fn() }));

it("identifies only an explicit standalone instruction", () => {
  for (const text of ["请采纳：“A 条件成立。”", "我确认采用「A 条件成立。」。", "Adopt: \"A 条件成立。\"" ]) {
    expect(adoptionStatement(text)).toBe("A 条件成立。");
  }
  for (const text of ["不采纳“A”", "请采纳“A”吗？", "同意继续", "论文引文：请采纳“A”",
    "请采纳“A”，但先不做决定", "请采纳“外层“引语””。", 'He said: Adopt "A".']) {
    expect(adoptionStatement(text)).toBeUndefined();
  }
});

it("prepares only the uniquely bound proposal, recording nothing until delivery is acknowledged", async () => {
  vi.mocked(sessionWorks).mockResolvedValue(["w"]);
  vi.mocked(loadProjectResearch).mockResolvedValue({works:[{id:"w",changes:[
    {change_id:"a",standing:"proposed",statement:"A"}]}]} as Awaited<ReturnType<typeof loadProjectResearch>>);
  const accepted = await prepareComposerAdoption("p","opencode","session","请采纳“A”");
  expect(adoptChange).not.toHaveBeenCalled();
  await accepted?.();
  expect(adoptChange).toHaveBeenCalledWith({projectId:"p",workId:"w",changeId:"a"},expect.any(String),
    {expression:"请采纳“A”",runtime:"opencode",nativeSession:"session"});
  vi.mocked(sessionWorks).mockResolvedValue(["w","another"]);
  expect(await prepareComposerAdoption("p","opencode","session","请采纳“A”")).toBeUndefined();
});
