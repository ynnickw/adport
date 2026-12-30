import { totals } from '../apify/report.js';
const hook=new URL(process.env.TEAMS_WORKFLOW_URL);
if(hook.protocol!=='https:' || !['.logic.azure.com','.environment.api.powerplatform.com'].some(s=>hook.hostname.endsWith(s))) throw Error('Use an HTTPS Teams Workflow endpoint');
const rows=await totals(process.env.ADPORT_API_KEY,'yesterday');
if(rows.length){
  const {start,end}=rows[0];
  const body=[{type:'TextBlock',weight:'Bolder',text:'Adport · '+start+' to '+end}];
  for(const x of rows){
    const hit=x.currency===process.env.WARNING_CURRENCY && Number(process.env.WARNING_AMOUNT)>0 && x.spend>=Number(process.env.WARNING_AMOUNT);
    body.push({type:'TextBlock',wrap:true,text:(hit?'Spend warning · ':'')+x.currency+' · Spend '+(x.spend??'N/A')+' · ROAS '+(x.roas??'N/A')+' · Conversions '+(x.conversions??'N/A')});
  }
  const res=await fetch(hook,{method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),headers:{'Content-Type':'application/json'},body:JSON.stringify({
    type:'message',attachments:[{contentType:'application/vnd.microsoft.card.adaptive',contentUrl:null,content:{type:'AdaptiveCard',version:'1.4',body}}]
  })}).catch(()=>{throw Error('Teams delivery failed')});
  if(!res.ok) throw Error('Teams HTTP '+res.status);
}
