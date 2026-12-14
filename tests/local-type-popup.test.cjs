const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function setup(){
  const nodes={},messages=[],saved=[];
  const element=()=>({value:'',textContent:'',children:[],querySelectorAll:()=>[],replaceChildren(){this.children=[];},append(e){this.children.push(e);}});
  const document={getElementById:id=>nodes[id]??(nodes[id]=element()),createElement:element,createTextNode:text=>({textContent:text})};
  const ctx=vm.createContext({document,URL,setInterval:()=>{},chrome:{runtime:{sendMessage:async msg=>{messages.push(msg);return {accepted:true};}},storage:{local:{get:()=>new Promise(()=>{}),set:async state=>saved.push(state)}},permissions:{request:async()=>true}}});
  for(const name of ['core.js','popup.js'])vm.runInContext(fs.readFileSync(require.resolve('../'+name),'utf8'),ctx);
  vm.runInContext("paint({settings:{destination:'jira',localType:'Доработка'},localTypes:['Улучшение','Задача','Ошибка'],ready:true,busy:false});",ctx);
  return {ctx,nodes,messages,saved};
}
test('local Jira types are available in the popup without silent substitution',()=>{
  const {nodes}=setup();
  assert.equal(nodes.localSettings.hidden,false);
  assert.deepEqual(nodes.localTypes.children.map(o=>o.value),['Улучшение','Задача','Ошибка']);
  assert.equal(nodes.localType.value,'Доработка');
});
test('metadata loading works before entering source or date and does not start transfer',async()=>{
  const {ctx,messages,nodes}=setup();await vm.runInContext("act('loadLocal')",ctx);
  assert.equal(messages.length,1);assert.equal(messages[0].command,'loadLocal');
  assert.match(nodes.status.textContent,/Загружаю типы/);
});
test('the chosen type survives popup draft and is sent with source reading',async()=>{
  const {ctx,nodes,messages,saved}=setup();
  nodes.localType.value='Улучшение';nodes.source.value='https://jira.mos.social/browse/KISEMIAS2019-22334';nodes.date.value='2026-12-21';
  await vm.runInContext("act('read')",ctx);
  assert.equal(messages[0].data.localType,'Улучшение');assert.equal(saved[0].popupDraft.localType,'Улучшение');
});
test('Redmine does not display local type settings',()=>{
  const {ctx,nodes}=setup();nodes.destination.value='redmine';vm.runInContext('paint(snapshot)',ctx);
  assert.equal(nodes.localSettings.hidden,true);
});
test('transfer uses the explicitly selected type',async()=>{
  const {ctx,nodes,messages}=setup();nodes.localType.value='Ошибка';nodes.source.value='https://jira.mos.social/browse/KISEMIAS2019-22334';nodes.date.value='2026-12-21';
  vm.runInContext("snapshot.issue={url:'https://jira.mos.social/browse/KISEMIAS2019-22334',images:[],links:[]};",ctx);
  await vm.runInContext("act('transfer')",ctx);
  assert.equal(messages[0].command,'transfer');assert.equal(messages[0].data.localType,'Ошибка');
});
