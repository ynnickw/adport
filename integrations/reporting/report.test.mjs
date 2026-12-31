import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {totals} from './apify/report.js';
import {sales as shop} from './shopify/sales.mjs';
import {sales as hub} from './hubspot/sales.mjs';
const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const group={currency:'USD',metrics:{spend:540,conversions:20,conversion_value:800,roas:1.48},account_id:'private'};
const r={summary:{complete:true,groups:[group,{currency:'EUR',metrics:{spend:25,conversions:0,roas:null}}]},errors:[],warnings:[],resolved_date_range:{start:'2026-12-29',end:'2026-12-29'}};
test('editor and actor only return complete currency totals',async t=>{
  assert.equal(read('apify/report.js'),read('vscode/report.mjs'));
  const mock=t.mock.method(globalThis,'fetch',async(url,init)=>{
    assert.equal(url,'https://app.adport.dev/api/v1/tools/report');
    assert.equal(init.redirect,'error'); assert.equal(init.headers.Authorization,'Bearer test');
    return Response.json(r);
  });
  const rows=await totals('test','yesterday');
  assert.equal(rows.length,2);
  assert.equal(rows[1].roas,null);
  assert(!JSON.stringify(rows).includes('private'));
  for(const change of [{truncated:true},{warnings:['partial']},{errors:[{}]},{summary:{complete:false}}]){
    mock.mock.mockImplementationOnce(async()=>Response.json({...r,...change}));
    await assert.rejects(totals('test','today'),/Incomplete/);
  }
});
test('extension loads commands, clears secrets and handles missing keys',async t=>{
  const funcs={},keys=new Map();let provider;
  const vscode={EventEmitter:class{fire(){}},TreeItem:class{constructor(label){this.label=label}},
    commands:{registerCommand:(name,fn)=>{funcs[name]=fn}},
    window:{registerTreeDataProvider:(_,p)=>{provider=p},showInputBox:async()=>'test'}};
  const exports={};
  runInNewContext(read('vscode/extension.cjs'),{exports,require:()=>vscode});
  exports.activate({subscriptions:[],secrets:{store:(k,v)=>keys.set(k,v),get:k=>keys.get(k),delete:k=>keys.delete(k)}});
  assert.equal((await provider.getChildren())[0].command.command,'adport.key');
  await funcs['adport.key']();assert.equal(keys.get('key'),'test');await funcs['adport.clear']();assert.equal(keys.size,0);
});
for(const name of readdirSync(new URL('n8n/',import.meta.url)).filter(s=>s.endsWith('.json'))){
  test(name,()=>{
    const w=JSON.parse(read('n8n/'+name));
    assert(!w.active);
    const run=data=>runInNewContext('(function(){'+w.nodes[2].parameters.jsCode+'})()',{$input:{first:()=>({json:data})},$:()=>({first:()=>({json:data})})});
    assert.throws(()=>run({...r,truncated:true}));
    assert.throws(()=>run({...r,errors:[{}]}));
    assert.throws(()=>run({...r,warnings:['partial']}));
    assert.equal(run({...r,summary:{complete:true,groups:[]}}).length,0);
    const rows=run(r);
    assert.equal(rows.length,/warning|low-roas/.test(name)?1:2);
    assert(!JSON.stringify(rows).includes('private'));
    if(name==='cost-per-conversion.json'){
      assert.equal(rows[0].json.cost_per_conversion,27);
      assert.equal(rows[1].json.cost_per_conversion,null);
    }
  });
}
test('Shopify ignores test and cancelled orders. HubSpot requires a complete result',async t=>{
  const order={displayFinancialStatus:'PAID',currentTotalPriceSet:{shopMoney:{amount:'15',currencyCode:'USD'}}};
  const mock=t.mock.method(globalThis,'fetch',async()=>Response.json({data:{orders:{pageInfo:{hasNextPage:false},nodes:[order,{...order,test:true},{...order,cancelledAt:'2026'}]}}}));
  const env={SHOPIFY_SHOP:'test.myshopify.com',SHOPIFY_ADMIN_TOKEN:'example',HUBSPOT_TOKEN:'example'};
  assert.equal((await shop(r.resolved_date_range,env)).length,1);
  mock.mock.mockImplementationOnce(async()=>Response.json({results:[],total:1}));
  await assert.rejects(hub(r.resolved_date_range,env),/Incomplete/);
});
test('Google reports validate coverage and exclude account details',()=>{
  for(const dir of ['google-sheets','data-studio']){
    const context={DataStudioApp:{createCommunityConnector:()=>({})},UrlFetchApp:{fetch:()=>({getResponseCode:()=>200,getContentText:()=>JSON.stringify(r)})}};
    runInNewContext(read(dir+'/Code.gs'),context);
    const rows=context.readAdport_('test','yesterday');
    assert.equal(rows[1][5],null);
    assert.equal(rows[0][2],540);
  }
});
test('cost flags distinguish missing inputs, over-target and zero conversions',()=>{
  const w=JSON.parse(read('n8n/cost-per-conversion.json'));
  const rows=[{currency:'USD',cost_per_conversion:20,spend:80,conversions:4},{currency:'EUR',cost_per_conversion:null,spend:25,conversions:0},{currency:'GBP',cost_per_conversion:3,spend:9,conversions:3},{currency:'USD',cost_per_conversion:null,spend:null,conversions:2}];
  const targets=JSON.parse(w.nodes[3].parameters.jsonOutput).targets;
  const out=runInNewContext('(function(){'+w.nodes[4].parameters.jsCode+'})()',{$input:{all:()=>rows.map(x=>({json:{...x,targets}}))}});
  assert.deepEqual(Array.from(out,x=>x.json.status),['above target','spend without conversions','no target','missing metrics']);
  assert.equal(out[0].json.variance_pct,11.11);
});
test('Teams uses the configured endpoint and sends only totals',async t=>{
  const before=process.env;
  process.env={...before,ADPORT_API_KEY:'fixture',TEAMS_WORKFLOW_URL:'https://test.logic.azure.com/hook',WARNING_AMOUNT:'500',WARNING_CURRENCY:'USD'};
  t.after(()=>{process.env=before});
  const network=t.mock.method(globalThis,'fetch',async (url,init)=>{
    if(String(url).includes('app.adport.dev'))return Response.json(r);
    assert.equal(String(url),process.env.TEAMS_WORKFLOW_URL);
    assert.equal(init.headers.Authorization,undefined);
    assert.match(init.body,/Spend warning/);
    assert.doesNotMatch(init.body,/private/);
    return new Response(null,{status:202});
  });
  await import('./teams/digest.mjs');
  assert.equal(network.mock.callCount(),2);
});

test('Sheets disconnect clears current and obsolete targets only for the selected file', () => {
  const properties = new Map(Object.entries({
    first:'test-key', 'timer-first':'1', 'target-1':'first', 'target-0':'first',
    other:'another-key', 'timer-other':'2', 'target-2':'other',
  }));
  const deleted = [];
  const context = {
    PropertiesService:{getUserProperties:()=>({
      getKeys:()=>[...properties.keys()], getProperty:key=>properties.get(key),
      deleteProperty:key=>properties.delete(key),
    })},
    ScriptApp:{
      getProjectTriggers:()=>['1','2'].map(id=>({getUniqueId:()=>id})),
      deleteTrigger:t=>deleted.push(t.getUniqueId()),
    },
    SpreadsheetApp:{getActive:()=>({getId:()=>'first'})},
  };
  runInNewContext(read('google-sheets/Code.gs')+'\ndisconnectAdport(); disconnectAdport();',context);
  assert.deepEqual(deleted,['1']);
  assert.deepEqual(Object.fromEntries(properties),{other:'another-key','timer-other':'2','target-2':'other'});
});

test('CPA review compares matching currencies and sends one exception digest only',()=>{
  const w=JSON.parse(read('n8n/cost-per-conversion.json'));
  const run=(id,rows,week=r)=>runInNewContext('(function(){'+w.nodes.find(n=>n.id===id).parameters.jsCode+'})()',{
    $input:{all:()=>rows.map(json=>({json}))},$:()=>({first:()=>({json:week})}),
  }).map(item=>item.json);
  const usd={currency:'USD',status:'within target',cost_per_conversion:33.75,start:'2026-12-29'};
  const eur={currency:'EUR',status:'spend without conversions',spend:25,cost_per_conversion:null};
  const rows=run('compare',[eur,usd]);
  assert.equal(rows[0].change_pct,null);
  assert.equal(rows[1].change_pct,25);
  const digest=run('digest',rows);
  assert.equal(digest.length,1);
  assert.match(digest[0].text,/EUR.*without conversions/);
  assert.match(digest[0].text,/USD.*25%/);
  assert.equal(run('digest',run('compare',[{...usd,cost_per_conversion:25}])).length,0);
  assert.throws(()=>run('compare',[usd],{...r,truncated:true}));
});
