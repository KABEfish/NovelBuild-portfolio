import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const db = new DatabaseSync(':memory:')
const run = (sql) => db.exec(sql)
const one = (sql) => db.prepare(sql).get()
const migration = (file) =>
  run(readFileSync(new URL('../drizzle/' + file, import.meta.url), 'utf8'))
run('PRAGMA foreign_keys=ON')
migration('0000_faithful_bucky.sql')
run("INSERT INTO versions VALUES(1,'legacy')")
migration('0001_abnormal_garia.sql')
assert.equal(one('SELECT data FROM versions').data, 'legacy')
run(`INSERT INTO works(id,title) VALUES('w','霧'),('x','霧');
INSERT INTO chapters(id,work_id) VALUES('c','x');
INSERT INTO scenes(id,work_id,words) VALUES('s','w',3284),('b','w',2500);
INSERT INTO characters(id,work_id,name) VALUES('p','w','澪'),('q','x','澪');
INSERT INTO scene_characters(id,work_id,scene_id,character_id) VALUES('r','w','s','p');
INSERT INTO changes(id,work_id,source,action) VALUES('op','w','mcp','finish');
INSERT INTO activities(id,work_id,scene_id,operation_id,performed_on,kind)
VALUES('a','w','s','op','2026-12-30','draft_done');
INSERT INTO plan_assignments(id,work_id,scene_id) VALUES('first','w','s');`)
assert.throws(() => run("UPDATE scenes SET chapter_id='c' WHERE id='s'"), /FOREIGN KEY/)
assert.throws(() => run("UPDATE scene_characters SET character_id='q'"), /FOREIGN KEY/)
assert.throws(() => run('INSERT INTO changes SELECT * FROM changes'), /UNIQUE/)
const carry =
  "INSERT INTO plan_assignments(id,work_id,scene_id,previous_id) VALUES('next','w','s','first')"
assert.throws(() => run(carry), /UNIQUE/)
run('UPDATE plan_assignments SET closed_at=CURRENT_TIMESTAMP')
run(carry)
const words = () => one('SELECT sum(words) n FROM scenes WHERE deleted_at IS NULL').n
assert.equal(words(), 5784)
run("UPDATE scenes SET deleted_at=CURRENT_TIMESTAMP WHERE id='s'")
assert.equal(words(), 2500)
run("UPDATE scenes SET deleted_at=NULL WHERE id='s'")
assert.equal(words(), 5784)
assert.equal(one('SELECT count(DISTINCT performed_on) n FROM activities WHERE delta=0').n, 1)
assert.equal(one('SELECT character_id FROM scene_characters').character_id, 'p')
assert.equal(one('PRAGMA foreign_key_check'), undefined)
db.close()
console.log('OK: migration, isolation, carry, operation ID, zero-delta activity, trash and restore')
