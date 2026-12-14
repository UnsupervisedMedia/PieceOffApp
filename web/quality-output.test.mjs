import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { checkOutput } from './quality-output.mjs';

const cases = [];
function test(name, run) {cases.push({name, run});}

async function built(source, verify) {
  const dir = mkdtempSync(join(tmpdir(), 'pieceoff-quality-'));
  try {
    const path = join(dir, 'client.js');
    writeFileSync(path, source);
    await checkOutput([path]);
    const output = readFileSync(path, 'utf8');
    const context = {};
    runInNewContext(output, context);
    await verify(context, output);
  } finally {rmSync(dir, { recursive: true, force: true });}
}

test('module bindings referenced by earlier functions keep their values', async () => {
  await built('function read(){return value}var value=2;globalThis.result=read();', (c) => assert.equal(c.result, 2));
});
test('renaming unused destructured fields preserves property lookup and rest', async () => {
  await built('const {type:t,...r}={type:"chat",text:"hello"};globalThis.result=r.text;', (c, s) => {
    assert.equal(c.result, 'hello');
    assert.match(s, /type:_t/);
  });
});
test('generated async loading retains promise and rejection behavior', async () => {
  await built('async function load(x){if(x==="fail"){return await Promise.reject(new Error("load failed"));}if(x){return await Promise.resolve(4)}else{const result=await Promise.resolve(5);return result}function accepts(t){switch(t){case "ok":return true}return false}}globalThis.result=load(true);globalThis.other=load(false);globalThis.reject=()=>load("fail");', async (c) => {
    assert.equal(await c.result, 4);
    assert.equal(await c.other, 5);
    await assert.rejects(c.reject(), /load failed/);
  });
});
test('the gate rejects complex authored control flow', async () => {
  const decisions = Array.from({length: 16}, (_, i) => `if(x===${i}){return ${i};}`).join('');
  await assert.rejects(built(`globalThis.pick=function(x){${decisions}return -1;};`, () => {}), /complexity/);
});

test('generated shadowed bindings retain inner and outer values', async () => {
  await built('function outer(x){function inner(x){return x+1}return [x,inner(4)]}globalThis.result=outer(2);', (c) => {
    assert.deepEqual(Array.from(c.result), [2, 5]);
  });
});
test('an eager read before a generated module declaration fails closed', async () => {
  await assert.rejects(built('globalThis.result=value;var value=2;', () => {}), /before module initialization/);
});

for (const {name, run} of cases) {await run(); console.log(`ok: ${name}`);}
console.log(`${cases.length} generated-output checks passed`);
