import { writeFileSync } from 'node:fs';
const write=(path,val)=>writeFileSync(new URL(path,import.meta.url),JSON.stringify(val,null,2)+'\n');
const request={level:'account',date_range:'yesterday',metrics:['spend','conversions','conversion_value','roas'],limit:1000,continue_on_error:true};
const url='https://app.adport.dev/api/v1/tools/report';
write('postman/Adport.postman_collection.json',{
 info:{name:'Adport • Advertising reports',schema:'https://schema.getpostman.com/json/collection/v2.1.0/collection.json',description:'Read reports from [Adport](https://www.adport.dev). Store a separate tools:read key in Postman Vault as adport-key. Responses can contain account details. Do not publish live responses.'},
 auth:{type:'bearer',bearer:[{key:'token',type:'string',value:'{{vault:adport-key}}'}]},
 item:['today','yesterday','last_7_days'].map(date_range=>({name:'Account performance · '+date_range.replaceAll('_',' '),request:{method:'POST',url,header:[{key:'Content-Type',value:'application/json'}],body:{mode:'raw',raw:JSON.stringify({...request,date_range},null,2)}},event:[{listen:'test',script:{type:'text/javascript',exec:["pm.test('Complete report', () => {","  pm.response.to.have.status(200);","  const r = pm.response.json();","  pm.expect(r.summary.complete && !r.truncated && !r.errors.length && !r.warnings.length).to.equal(true);","});"]}}]}))
});
const check=`const r=$input.first().json;
if (!r.summary.complete || r.truncated || r.errors.length || r.warnings.length) throw Error('Incomplete Adport report. Check project connections.');
const rows=r.summary.groups.map(({currency,metrics:m})=>{
 if(!/^[A-Z]{3}$/.test(currency)) throw Error('Missing currency');
 return {start:r.resolved_date_range.start,end:r.resolved_date_range.end,currency,spend:m.spend,conversions:m.conversions,value:m.conversion_value,roas:m.roas};
});
`;
const rows='return rows.map(json=>({json}));';
const digest="return rows.map(x=>({json:{text:[x.start,x.end,x.currency,'Spend',x.spend??'N/A','ROAS',x.roas??'N/A','Conversions',x.conversions??'N/A'].join(' ')}}));";
const csv=['convertToFile',1.1,{operation:'csv',options:{fileName:'adport.csv'}}];
const slack=['slack',2.3,{resource:'message',operation:'post',select:'channel',channelId:{__rl:true,mode:'id',value:''},text:'={{ $json.text }}',otherOptions:{}}];
const email=['emailSend',2.1,{fromEmail:'',toEmail:'',subject:'Adport performance',emailFormat:'text',text:'={{ $json.text }}',options:{}}];
const config=[
 ['daily-slack','Send daily ad spend and ROAS to Slack','yesterday',digest,slack,'Select a private Slack channel and Slack credentials.'],
 ['weekly-email','Email weekly ad performance by currency','last_7_days',digest,email,'Set SMTP credentials and authorized sender and recipient addresses.'],
 ['weekly-csv','Export weekly advertising results to CSV','last_7_days',rows,csv,'Download the CSV from the last node or attach your private storage node.'],
 ['spend-warning','Flag daily USD spend above a limit in Slack','yesterday',"const threshold=500; rows.splice(0,rows.length,...rows.filter(x=>x.currency==='USD' && x.spend>=threshold));\n"+digest,slack,'Edit the USD 500 limit in the code node. Select private Slack credentials and channel.'],
 ['daily-sheets','Append daily ad metrics to Google Sheets','yesterday',rows,['googleSheets',4.6,{operation:'append',documentId:{__rl:true,mode:'id',value:''},sheetName:{__rl:true,mode:'name',value:'Adport'},columns:{mappingMode:'autoMapInputData',value:{}},options:{}}],'Connect Google Sheets and select a private sheet with headers start, end, currency, spend, conversions, value, roas. Each rerun appends rows.'],
 ['low-roas','Email a low ROAS alert for daily spend by currency','yesterday',"rows.splice(0,rows.length,...rows.filter(x=>x.spend>0 && x.roas!=null && x.roas<2));\n"+digest,email,'Checks aggregate ROAS by currency. Adjust 2 in the code node. Set SMTP, sender and recipient.'],
 ['daily-discord','Send a daily advertising digest to Discord','yesterday',digest,['discord',2,{authentication:'webhook',resource:'message',operation:'send',content:'={{ $json.text }}',options:{}}],'Choose a webhook credential for a private Discord channel.'],
 ['cost-per-conversion','Calculate cost per conversion by currency in CSV','yesterday',"for(const x of rows)x.cost_per_conversion=x.conversions>0 && x.spend!=null?x.spend/x.conversions:null;\n"+rows,csv,'Download the CSV. Missing or zero conversions leave the cost blank.']
];
for(const [slug,name,period,code,[dest,v,params],note] of config){
 const weekly=period==='last_7_days';
 const node=(name,type,typeVersion,parameters,i)=>({name,type:type.includes('.')?type:'n8n-nodes-base.'+type,typeVersion,parameters,position:[i*255,300],id:slug+'-'+i});
 const nodes=[node('Schedule','scheduleTrigger',1.2,{rule:{interval:[weekly?{field:'weeks',weeksInterval:1,triggerAtDay:[1],triggerAtHour:9}:{field:'days',daysInterval:1,triggerAtHour:9}]}},0),
 node('Adport','n8n-nodes-adport.adport',1,{operation:'getReport',period},1),
 node('Check and summarize','code',2,{jsCode:check+code},2),node('Destination',dest,v,params,3),
 node('Setup','stickyNote',1,{width:930,height:190,content:'## '+name+'\nInstall n8n-nodes-adport and choose a read-only [Adport](https://www.adport.dev/integrations/n8n) credential. '+note+' Test before activating. Report failures stop delivery. No rows means no delivery. Execution history may include account identifiers.'},4)];
 nodes[4].position=[0,40];
 if(slug==='cost-per-conversion'){
   nodes[0].name='Run daily at 09 UTC';
   nodes[1].name='Read yesterday’s account totals';
   nodes[2].name='Reject partial data and calculate unit cost';
   nodes[3].name='Download the currency breakdown';
   nodes[4].parameters={width:940,height:250,content:`## Daily acquisition cost for paid media teams
Compare total spend with reported conversions in each currency. This avoids averaging account-level costs or converting exchange rates. Tested on self-hosted n8n 2.50.20 with n8n-nodes-adport 0.1.2.
### Setup
1. [Install the community node](https://github.com/ynnickw/n8n-nodes-adport#installation) on self-hosted n8n. Connect at least one advertising account in [Adport](https://www.adport.dev/integrations/n8n).
2. Create a dedicated project key with only tools:read in Developer settings. Choose it in an Adport API credential on the second node. Protect execution history because the report can contain account identifiers.
3. Execute once and download the binary file in the last node. Adjust the UTC schedule and execution retention before activation.`};
   nodes[4].position=[-60,-40];
   nodes.push(node('How to interpret the file','stickyNote',1,{width:930,height:175,content:`### Reading the CSV
Each row is a currency, not an account. Cost per conversion is spend divided by conversions. Blank cost means no positive conversions or no spend value. The workflow stops for partial reports, warnings, missing currencies and API errors. No rows means no file. Each run creates a separate file in execution history. Connect private storage for long-term retention.`},5));
   nodes[5].position=[-60,505];
   nodes[3].position=[1200,300];
   nodes[4].parameters.width=1450;
   nodes[5].parameters.width=1450;
   nodes[5].parameters.content=`### Tutorial · Set targets in your reporting currencies
Change the example targets in Set CPA targets. For USD 80 spend and 4 conversions the cost is USD 20. The example USD 18 target flags this row for review. EUR 25 with zero conversions instead flags spend without conversions. Unconfigured currencies keep their cost and show "no target". Use project totals for triage, not campaign attribution.

`+nodes[5].parameters.content;
   nodes[5].parameters.height=250;
   nodes.splice(3,0,
     node('Set CPA targets','set',3.4,{mode:'raw',jsonOutput:'{"targets":{"USD":18,"EUR":22}}',includeOtherFields:true,options:{}},3),
     node('Flag spend without conversions and target overruns','code',2,{jsCode:`return $input.all().map(({json})=>{
  const {targets,...row}=json;
  const target=targets[row.currency];
  const configured=Number.isFinite(target) && target>0;
  const cost=row.cost_per_conversion;
  const status=row.spend==null || row.conversions==null ? 'missing metrics'
    : row.conversions===0 && row.spend>0 ? 'spend without conversions'
    : cost==null ? 'no unit cost'
    : !configured ? 'no target'
    : cost>target ? 'above target' : 'within target';
  return {json:{...row,target:configured?target:null,status,variance_pct:configured&&cost!=null?Math.round((cost/target-1)*10000)/100:null}};
});`},4));
   nodes[3].id=slug+'-targets';nodes[4].id=slug+'-flags';
   nodes[4].position=[990,300];
   nodes[3].position=[750,300];
   nodes[6].id=slug+'-overview';nodes[7].id=slug+'-tutorial';
 }
 write('n8n/'+slug+'.json',{name,nodes,connections:Object.fromEntries(nodes.slice(0,nodes.findIndex(n=>n.type.endsWith('.convertToFile')||n.name==='Destination')).map(({name},i)=>[name,{main:[[{node:nodes[i+1].name,type:'main',index:0}]]}])),settings:{timezone:'UTC',executionOrder:'v1'},active:false});
}
write('grafana/dashboard.json',{
  title:'Adport · Advertising performance',schemaVersion:39,timezone:'utc',time:{from:'now-30d',to:'now'},
  __inputs:[{name:'DS_ADPORT',label:'Adport reports',type:'datasource',pluginId:'postgres',pluginName:'PostgreSQL'}],
  panels:['spend','conversions','roas'].map((m,i)=>({id:i+1,title:m==='roas'?'ROAS':m[0].toUpperCase()+m.slice(1),type:'timeseries',gridPos:{x:0,y:i*8,w:24,h:8},
    datasource:{type:'postgres',uid:'${DS_ADPORT}'},targets:[{refId:'A',format:'time_series',rawQuery:true,rawSql:'SELECT "time", '+m+' AS value, metric FROM public.adport_grafana WHERE $__timeFilter("time") ORDER BY 1'}]})),
  __requires:[
    {type:'grafana',id:'grafana',name:'Grafana',version:'11.0.0'},
    {type:'datasource',id:'postgres',name:'PostgreSQL',version:'1.0.0'},
    {type:'panel',id:'timeseries',name:'Time series',version:''}
  ]
});
