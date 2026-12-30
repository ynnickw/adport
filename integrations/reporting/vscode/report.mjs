export async function totals(key,period) {
  if (!key || !['today','yesterday','last_7_days'].includes(period)) throw Error('Check the project key and period.');
  const response=await fetch('https://app.adport.dev/api/v1/tools/report',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(45000),
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify({level:'account',date_range:period,limit:1000,metrics:['spend','conversions','conversion_value','roas']})
  });
  if(!response.ok) throw Error('Adport HTTP '+response.status);
  const r=await response.json();
  if(!r.summary.complete || r.truncated || r.errors.length || r.warnings.length) throw Error('Incomplete report. Check Adport.');
  return r.summary.groups.map(({currency,metrics:m})=>{
    if(!/^[A-Z]{3}$/.test(currency)) throw Error('Missing currency');
    return {start:r.resolved_date_range.start,end:r.resolved_date_range.end,currency,spend:m.spend,conversions:m.conversions,value:m.conversion_value,roas:m.roas};
  });
}
