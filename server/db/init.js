import { checkDatabaseHealth, closeDatabase, initDatabase } from './database.js';
import { initStore } from './store.js';

initDatabase();
initStore();
const health = checkDatabaseHealth();
console.log('班镜 ClassLens 数据库初始化成功：');
console.log(JSON.stringify(health, null, 2));
closeDatabase();
