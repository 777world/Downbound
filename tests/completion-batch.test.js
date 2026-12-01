const test = require("node:test");
const assert = require("node:assert/strict");
const { createCompletionBatch } = require("../src/shared/completion-batch.mjs");
function fixture() {
  let time = 0, id = 0;
  const tasks = new Map(), reports = [];
  const batch = createCompletionBatch(x => reports.push(x), {
    now: () => time, schedule: (fn, ms) => { tasks.set(++id, { fn, at: time + ms }); return id; }, cancel: key => tasks.delete(key),
  });
  function advance(target) {
    while (true) {
      const next = [...tasks].sort((a,b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > target) break;
      time = next[1].at; tasks.delete(next[0]); next[1].fn();
    }
    time = target;
  }
  return { batch, advance, reports, tasks };
}
test("40 near-simultaneous completions generate one exact-count alert", () => {
  const f = fixture();
  for(let i=0;i<40;i++){f.advance(i*20);f.batch.add(i);}
  f.advance(3000);
  assert.deepEqual(f.reports,[{count:40,latest:39}]);
  assert.equal(f.tasks.size,0);
});
test("continuous completions remain bounded and preserve counts", () => {
  const f=fixture();
  for(let i=0;i<40;i++){f.advance(i*1000);f.batch.add(i);}
  f.advance(60000);
  assert.ok(f.reports.length <= 5);
  assert.equal(f.reports.reduce((n,x)=>n+x.count,0),40);
});
test("single completion retains its filename; disposal cancels pending alerts", () => {
  const f=fixture(); f.batch.add("one.png");f.advance(1800);
  assert.deepEqual(f.reports,[{count:1,latest:"one.png"}]);
  f.batch.add("two.png");f.batch.clear();f.advance(50000);
  assert.equal(f.reports.length,1);
});
