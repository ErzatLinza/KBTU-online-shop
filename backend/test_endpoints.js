const fs = require('fs');
const vm = require('vm');
const assert = require('assert/strict');
const path = require('path');
const routes = new Map();
const calls = [];
const state = { stock: new Map([[1,20],[2,30]]), orders:new Map([[1,'Pending']]), fail:false, failOn:'' };
let released=0;
async function query(sql, p=[]) {
  const s = sql.replace(/\s+/g,' ').trim(); calls.push({sql:s,params:p});
  if(state.fail || (state.failOn && s.includes(state.failOn))) throw Error('Simulated DB error');
  if(s.startsWith('SELECT 1 FROM categories')) return {rows:[{ '?column?':1 }],rowCount:1};
  if(s.startsWith('SELECT category_id AS')) return {rows:[{id:1,name:'Clothing'},{id:2,name:'Accessories'},{id:3,name:'Bags'},{id:4,name:'Stationery'},{id:5,name:'Souvenirs'}],rowCount:5};
  if(s.startsWith('SELECT p.product_id AS')) return {rows:[{id:1,name:'KBTU Hoodie',price:'18000',stock:state.stock.get(1),category:'Clothing'}],rowCount:1};
  if(s.startsWith('SELECT o.order_id AS')) return {rows:[{id:1,customer:'Alihan',email:'a@example.com',status:state.orders.get(1),total:'18000',date:'2026-11-26',items:[{name:'KBTU Hoodie',quantity:1,price:'18000'}]}],rowCount:1};
  if(s.startsWith('INSERT INTO products')) {if(p[3]==='Mystery')return {rows:[],rowCount:0};return {rows:[{id:11,name:p[0],price:p[1],stock:p[2]}],rowCount:1};}
  if(s.startsWith('UPDATE products SET stock_quantity = stock_quantity +')) {let v=state.stock.get(p[1]); if(v===undefined || v+p[0]<0)return {rows:[],rowCount:0};state.stock.set(p[1],v+p[0]);return {rows:[{id:p[1],stock:state.stock.get(p[1])}],rowCount:1};}
  if(s.startsWith('UPDATE orders SET status')) {if(!state.orders.has(p[1]))return {rows:[],rowCount:0};state.orders.set(p[1],p[0]);return {rows:[{id:p[1],status:p[0]}],rowCount:1};}
  if(s.startsWith('SELECT product_id, product_name, price, stock_quantity')) {const n=state.stock.get(p[0]);return {rows:n===undefined?[]:[{product_id:p[0],product_name:'KBTU Hoodie',price:'18000',stock_quantity:n}],rowCount:n===undefined?0:1};}
  if(s.startsWith('INSERT INTO customers'))return {rows:[{customer_id:17}],rowCount:1};
  if(s.startsWith('INSERT INTO orders'))return {rows:[{id:91,total:p[1],status:'Pending',date:'2026-11-26'}],rowCount:1};
  if(s.startsWith('UPDATE products SET stock_quantity = stock_quantity -')) {state.stock.set(p[1], state.stock.get(p[1])-p[0]);return {rows:[],rowCount:1};}
  if(s.startsWith('INSERT INTO order_items'))return {rows:[],rowCount:1};
  if(['BEGIN','COMMIT','ROLLBACK'].includes(s))return {rows:[],rowCount:0};
  throw Error('Unexpected SQL: '+s);
}
const pool={query,connect:async()=>({query,release:()=>released++})};
const app={use:()=>{},get:(p,fn)=>routes.set('GET '+p,fn),post:(p,fn)=>routes.set('POST '+p,fn),patch:(p,fn)=>routes.set('PATCH '+p,fn),listen:()=>{}};
const express=()=>app; express.json=()=>()=>{};
const fakeRequire = n=> n==='dotenv'?{config:()=>{}}:n==='express'?express:n==='pg'?{Pool:class {constructor(){return pool;}}}:n==='path'?path:require(n);
const source=fs.readFileSync(path.join(__dirname,'server.js'),'utf8');
vm.runInNewContext(source,{require:fakeRequire,__dirname,__filename:path.join(__dirname,'server.js'),console:{log:()=>{},error:()=>{}},process,Number,String,Map,Array,JSON,Date,Set,Error});
const tests=[];
async function invoke(method, endpoint, body={}, params={}) {const fn=routes.get(method+' '+endpoint);assert.ok(fn,'Endpoint missing: '+method+' '+endpoint);const r={statusCode:200,payload:null,status(v){this.statusCode=v;return this;},json(v){this.payload=v;return this;},sendFile(p){this.payload=p;return this;}};await fn({body,params},r);return r;}
async function test(name, method,endpoint,body,params,expectedStatus,check=()=>{}) {try{const r=await invoke(method,endpoint,body,params);assert.equal(r.statusCode,expectedStatus);await check(r);tests.push({number:tests.length+1,name,method,endpoint,expected_status:expectedStatus,actual_status:r.statusCode,result:'PASS'});}catch(e){tests.push({number:tests.length+1,name,method,endpoint,expected_status:expectedStatus,actual_status:'ERROR',result:'FAIL',detail:e.message});}}
(async()=>{
await test('База доступна','GET','/api/health',{}, {},200,r=>assert.equal(r.payload.database,'connected'));
state.fail=true;await test('Ошибка подключения к БД','GET','/api/health',{}, {},503,r=>assert.equal(r.payload.database,'unavailable'));state.fail=false;
await test('Список пяти категорий','GET','/api/categories',{}, {},200,r=>assert.equal(r.payload.length,5));
await test('Каталог товаров','GET','/api/products',{}, {},200,r=>assert.equal(r.payload[0].name,'KBTU Hoodie'));
await test('Список заказов','GET','/api/orders',{}, {},200,r=>assert.ok(r.payload[0].items.length));
await test('Добавление товара','POST','/api/products',{name:'New KBTU Pen',category:'Stationery',price:1000,stock:4},{},201,r=>assert.equal(r.payload.name,'New KBTU Pen'));
await test('Товар с отрицательной ценой','POST','/api/products',{name:'Pen',category:'Stationery',price:-1,stock:2},{},400);
await test('Неизвестная категория','POST','/api/products',{name:'Pen',category:'Mystery',price:100,stock:2},{},400);
await test('Увеличение остатков','PATCH','/api/products/:id/stock',{amount:1},{id:'1'},200,r=>assert.equal(r.payload.stock,21));
await test('Уменьшение остатков','PATCH','/api/products/:id/stock',{amount:-1},{id:'1'},200,r=>assert.equal(r.payload.stock,20));
await test('Запрещённое изменение +3','PATCH','/api/products/:id/stock',{amount:3},{id:'1'},400);
state.stock.set(2,0);await test('Нельзя уйти в минус по складу','PATCH','/api/products/:id/stock',{amount:-1},{id:'2'},409);
await test('Статус Pending на Paid','PATCH','/api/orders/:id/status',{status:'Paid'},{id:'1'},200,r=>assert.equal(r.payload.status,'Paid'));
await test('Статус Paid на Shipped','PATCH','/api/orders/:id/status',{status:'Shipped'},{id:'1'},200,r=>assert.equal(r.payload.status,'Shipped'));
await test('Статус Shipped на Delivered','PATCH','/api/orders/:id/status',{status:'Delivered'},{id:'1'},200,r=>assert.equal(r.payload.status,'Delivered'));
await test('Неправильный статус','PATCH','/api/orders/:id/status',{status:'Cancelled'},{id:'1'},400);
await test('Несуществующий заказ','PATCH','/api/orders/:id/status',{status:'Paid'},{id:'999'},404);
await test('Неверный email в заказе','POST','/api/orders',{customerName:'A',customerEmail:'not-an-email',items:[{productId:1,quantity:1}]},{},400);
await test('Недостаточно товара для заказа','POST','/api/orders',{customerName:'A',customerEmail:'a@example.com',items:[{productId:1,quantity:21}]},{},409,r=>assert.equal(calls.at(-1).sql,'ROLLBACK'));
const prev=state.stock.get(1);await test('Заказ успешно создан и склад обновлён','POST','/api/orders',{customerName:'A',customerEmail:'a@example.com',items:[{productId:1,quantity:2}]},{},201,r=>{assert.equal(r.payload.total,36000);assert.equal(state.stock.get(1),prev-2);assert.ok(calls.some(x=>x.sql==='COMMIT'));assert.ok(released>0)});
const summary={date:'2026-11-26',source:'is_online_shop2.zip/server.js',environment:'Node.js 22, in-process mocked PostgreSQL pool; no real database',total:tests.length,passed:tests.filter(x=>x.result==='PASS').length,failed:tests.filter(x=>x.result==='FAIL').length,tests};
fs.writeFileSync(path.join(__dirname,'endpoint_test_results.json'),JSON.stringify(summary,null,2));
console.log(JSON.stringify({total:summary.total,passed:summary.passed,failed:summary.failed,failures:tests.filter(x=>x.result==='FAIL')},null,2));
if(summary.failed) process.exitCode=1;
})().catch(e=>{console.error(e);process.exit(1)});
