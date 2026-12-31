'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {openDatabase}=require('../server/database.cjs');
const dir=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'classlens-key-lock-')),'data');
let a=openDatabase(dir);a.db.exec('CREATE TABLE security_probe(v TEXT)');a.db.prepare('INSERT INTO security_probe VALUES(?)').run('persistent');
const original=a.key.toString('hex');
assert.throws(()=>openDatabase(dir),/已有运行中|锁/);
a.db.close();a.releaseLock();
a=openDatabase(dir);assert.equal(a.key.toString('hex'),original);assert.equal(a.db.prepare('SELECT v FROM security_probe').get().v,'persistent');a.db.close();a.releaseLock();
const keyfile=path.join(dir,process.platform==='win32'?'model-master-key.dpapi':'model-master-key');
const held=keyfile+'.held';fs.renameSync(keyfile,held);
try{assert.throws(()=>openDatabase(dir),/主密钥缺失/);assert.equal(fs.existsSync(keyfile),false,'must not silently generate replacement key');}finally{fs.renameSync(held,keyfile)}
a=openDatabase(dir);assert.equal(a.key.toString('hex'),original);assert.equal(a.db.prepare('SELECT v FROM security_probe').get().v,'persistent');a.db.close();a.releaseLock();
console.log('PASS: single-data-directory lock, persistent data, same key, existing database missing key fail-closed, restored key opens');
