import {read,check,summary} from './check.mjs';
import {readFileSync as file} from 'node:fs';
const data=[read(),JSON.parse(file(new URL('repeat.json',import.meta.url)))];
const output=[];
for(const [run,d] of data.entries()){
 check(d);
 for(const item of summary(d)){
  const rows=d.runs.find(a=>a.compat===item.compat).rows;
  const samples=rows.filter(r=>r.kind===item.name&&r.mode===item.mode&&r.round>=0);
  const control=n=>rows.find(r=>r.kind===n&&r.mode===item.mode);
  const fault=control('fault'),pause=control('pause');
  output.push({...item,pass:run,points:samples.map(o=>[o.totalUs/1000,o.cpuUs/1000,o.firstUs/1000,o.trace.pumps]),
    pause:pause.firstUs/1000,failure:[fault.status,fault.bytes,fault.completed]});
 }
}
console.log(JSON.stringify(output));
