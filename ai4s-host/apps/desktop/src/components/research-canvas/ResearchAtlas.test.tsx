import { expect, it } from "vitest";
import type { SessionMeta } from "@ai4s/sdk";
import type { ResearchWork } from "@/lib/kosmoxResearch";
import { resumeOptions, verifyOlderWorkSessions } from "./resumeResearchWork";

it("requires positive OpenCode lookup evidence for an older binding and skips stale sample IDs", async()=>{
  const ref = (nativeId:string,runtime="opencode") => ({nativeId,runtime});
  const lookedUp:string[]=[];
  const work={id:"w",sessionRefs:[ref("synthetic-native-producer"),ref("ses_old"),ref("ses_removed"),ref("ses_old"),ref("external-id","codex")]} as ResearchWork;
  const candidates=await verifyOlderWorkSessions(work,[],async id=>{
    lookedUp.push(id);
    return id==="ses_old"?{id,title:"Earlier measurement"}:null;
  });
  expect(lookedUp).toEqual(["ses_old","ses_removed"]);
  expect(candidates).toEqual({found:[ref("ses_old")],unavailable:false});
  const offline=await verifyOlderWorkSessions(work,[],async()=>{throw Error("offline")});
  expect(offline).toEqual({found:[],unavailable:true});
  const invalid={...work,sessionRefs:[ref("synthetic-native-producer")]};
  expect(resumeOptions(invalid,[{id:"synthetic-native-producer",title:"Old entry"}],()=>"opencode").active).toBeUndefined();
  expect(resumeOptions({...invalid,sessionRefs:[ref("native-opaque","codex")]},[{id:"native-opaque",title:"Native"}],()=>"codex").active?.nativeId).toBe("native-opaque");
});

const sessions: SessionMeta[] = [
  { id: "ses_one", title: "Prior analysis" }, { id: "ses_two", title: "Open analysis" },
  { id: "unrelated", title: "Other Work in the same folder", updated: 999999 },
];
const work: ResearchWork = {
  id: "w", title: "Analysis", status: "active", focus: "", updatedAt: "", events: [],
  sessionRefs: [{runtime:"opencode",nativeId:"ses_one"},{runtime:"opencode",nativeId:"ses_two"}],
};
const runtime = () => "opencode";
it("resumes the only running session explicitly associated with this Work", () => {
  const result = resumeOptions(work, sessions, runtime, id=>id==="ses_two" || id==="unrelated");
  expect(result.active?.nativeId).toBe("ses_two");
});
it("keeps multiple bindings as choices and never picks an unrelated recent conversation", () => {
  const result=resumeOptions(work, sessions, runtime);
  expect(result.active).toBeUndefined();
  expect(result.options.map(x=>x.nativeId)).toEqual(["ses_one","ses_two"]);
  expect(resumeOptions({...work,sessionRefs:[]},sessions,runtime).options).toEqual([]);
});
it("uses a recorded source only when its runtime also matches", () => {
  const data={...work,latestActivity:{id:"step",kind:"step.end",workId:"w",session:{runtime:"codex",nativeId:"ses_one"}}};
  expect(resumeOptions(data,sessions,runtime).active).toBeUndefined();
  expect(resumeOptions(data,sessions,id=>id==="ses_one"?"codex":runtime()).active?.nativeId).toBe("ses_one");
});
