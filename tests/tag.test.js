import test from 'node:test';
import assert from 'node:assert/strict';
import { TagRules, reach } from '../game/TagRules.js';
const mk = () => new TagRules(() => 0);
test('needs two players, then one is it', () => { const r = mk(); r.update(['a'], 0); assert.equal(r.state.rule, 'wait'); r.update(['a', 'b'], 0); assert.deepEqual(r.state, { rule: 'tag', it: ['a'] }); });
test('tag passes on, with no instant tag back', () => {
  const r = mk(); r.update(['a', 'b', 'c'], 0); assert.ok(!r.tag('b', 'c', 5000), 'only who is it can tag'); assert.ok(r.tag('a', 'b', 5000)); assert.deepEqual(r.state.it, ['b']);
  assert.ok(!r.tag('b', 'a', 5500)); assert.ok(r.tag('b', 'a', 7100));
});
test('infection spreads, ends and restarts with someone else', () => {
  const r = mk(), all = ['a', 'b', 'c', 'd']; r.update(all, 0); assert.equal(r.state.rule, 'infection');
  assert.ok(r.tag('a', 'b', 3000)); assert.ok(r.tag('b', 'c', 5000)); assert.ok(r.tag('a', 'd', 6000)); r.update(all, 6000); assert.equal(r.state.rule, 'over');
  assert.ok(!r.update(all, 9000)); r.update(all, 11001); assert.deepEqual(r.state, { rule: 'infection', it: ['b'] });
});
test('someone else becomes it when they leave; shrinking to three leaves one it', () => {
  const r = mk(); r.update(['a', 'b', 'c'], 0); r.update(['b', 'c'], 10); assert.deepEqual(r.state.it, ['b']);
  const s = mk(); s.adopt({ rule: 'infection', it: ['a', 'b'] }); s.update(['a', 'b', 'c'], 0); assert.deepEqual(s.state, { rule: 'tag', it: ['a'] });
});
test('a new host keeps the game going', () => { const r = mk(); r.adopt({ rule: 'infection', it: ['c'] }); assert.equal(r.update(['a', 'b', 'c', 'd'], 0), false); assert.deepEqual(r.state.it, ['c']); });
test('reach covers head and body', () => { const h = { x: 0, y: 1, z: 0 }; assert.ok(reach({ x: .2, y: .7, z: 0 }, h) < .21); assert.ok(reach({ x: 0, y: 0, z: 0 }, h) > .5); });
