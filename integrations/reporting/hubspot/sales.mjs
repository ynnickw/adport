export async function sales({start,end},env=process.env){
  if(!env.HUBSPOT_TOKEN) throw Error('Set a HubSpot token with crm.objects.deals.read');
  const filters=[{propertyName:'hs_is_closed_won',operator:'EQ',value:'true'},
    {propertyName:'closedate',operator:'BETWEEN',value:String(Date.parse(start+'T00:00:00Z')),highValue:String(Date.parse(end+'T23:59:59.999Z'))}];
  const result=[];
  let after;
  for(let i=0;i<50;i++){
    const response=await fetch('https://api.hubapi.com/crm/v3/objects/deals/search',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{Authorization:'Bearer '+env.HUBSPOT_TOKEN,'Content-Type':'application/json'},
      body:JSON.stringify({filterGroups:[{filters}],properties:['amount','deal_currency_code'],limit:200,after})});
    if(!response.ok) throw Error('HubSpot HTTP '+response.status);
    const data=await response.json();
    for(const {properties:p} of data.results) result.push({currency:p.deal_currency_code||env.HUBSPOT_SINGLE_CURRENCY,amount:p.amount});
    after=data.paging?.next?.after;
    if(!after && data.total===result.length)return result;
    if(!after || data.total>10000) break;
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  throw Error('Incomplete HubSpot pagination');
}
