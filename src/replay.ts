/** Replays all four weeks twice, memory off then on, and prints what the person had to do. */
import { controller } from "../data/scenario.ts";
import { Desk, WEEKS } from "./desk.ts";
import { Memory } from "./memory.ts";

for (const useMemory of [false, true]) {
  const desk = new Desk(new Memory(`precedent-replay-${Date.now()}`));
  desk.useMemory = useMemory;
  for (const week of WEEKS) {
    await desk.openWeek(week);
    await desk.answerWeek(week);
  }
  console.log(`\nMemory ${useMemory ? "ON" : "OFF"}`);
  console.table(desk.stats());
  if (!useMemory) continue;

  for (const c of desk.cases.values()) {
    const truth = controller[c.invoice.id];
    if (!c.exception || !truth) continue;
    const mark = c.overturned ? "OVERTURNED" : c.decision.level;
    console.log(`${c.invoice.id.padEnd(10)} ${mark.padEnd(11)} agent=${(c.decision.action ?? "-").padEnd(9)} controller=${truth.action.padEnd(9)} ${c.decision.why}`);
  }
  for (const op of ["retain", "recall"]) {
    const t = desk.memory.calls.filter((c) => c.op === op).map((c) => c.ms).sort((a, b) => a - b);
    console.log(`${op}: median ${t[t.length >> 1]} ms over the last ${t.length} calls`);
  }
  await desk.memory.forget();
}
