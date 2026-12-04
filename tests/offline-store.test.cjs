const test = require('node:test');
const assert = require('node:assert/strict');
const createStore = require('../src/offline-store.js');

function fixture(initial = null) {
  let value = initial;
  let fail = false;
  const storage = {
    getItem: () => value,
    setItem: (_, next) => { if (fail) throw new Error('storage blocked'); value = next; }
  };
  const create = () => createStore({ key: 'test', getStorage: () => storage, createSeed: () => ({ users: [], teams: [], applications: [] }) });
  return { create, get value() { return value; }, set fail(next) { fail = next; } };
}

test('insert, update and reload preserve data', async () => {
  const f = fixture();
  const store = f.create();
  const inserted = await store.from('teams').insert({ name: '测试队伍' }).select('*').single();
  assert.equal(inserted.error, null);
  assert.equal(inserted.data.name, '测试队伍');
  assert.equal((await store.from('teams').update({ name: '更新后' }).eq('id', inserted.data.id)).error, null);
  const loaded = await f.create().from('teams').select('*').eq('id', inserted.data.id).single();
  assert.equal(loaded.data.name, '更新后');
});

test('failed insert and update leave saved and in-memory data unchanged', async () => {
  const f = fixture();
  const store = f.create();
  await store.from('teams').insert({ id: 'one', name: '原队伍' });
  const saved = f.value;
  f.fail = true;
  assert.equal((await store.from('teams').insert({ name: '新队伍' })).error.code, 'LOCAL_STORAGE_UNAVAILABLE');
  assert.equal((await store.from('teams').update({ name: '改名' }).eq('id', 'one')).error.code, 'LOCAL_STORAGE_UNAVAILABLE');
  assert.equal(f.value, saved);
  assert.deepEqual((await store.from('teams').select('*')).data.map(row => row.name), ['原队伍']);
  f.fail = false;
  assert.equal((await store.from('teams').update({ name: '重试成功' }).eq('id', 'one')).error, null);
});

test('unreadable existing data is not overwritten', async () => {
  const f = fixture('{broken');
  const store = f.create();
  assert.equal((await store.from('users').insert({ name: '新用户' })).error.code, 'LOCAL_STORAGE_UNAVAILABLE');
  assert.equal(f.value, '{broken');
});
