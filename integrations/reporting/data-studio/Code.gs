const cc = DataStudioApp.createCommunityConnector();
function getAuthType(){return cc.newAuthTypeResponse().setAuthType(cc.AuthType.KEY).setHelpUrl('https://app.adport.dev/dashboard/developer').build();}
function setCredentials(req){
  try {readAdport_(req.key,'yesterday');} catch(e){return {errorCode:'INVALID_CREDENTIALS'};}
  PropertiesService.getUserProperties().setProperty('key',req.key);
  return {errorCode:'NONE'};
}
function resetAuth(){PropertiesService.getUserProperties().deleteProperty('key');}
function isAuthValid(){return !!PropertiesService.getUserProperties().getProperty('key');}
function isAdminUser(){return false;}
function getConfig(){
  const config=cc.getConfig();
  config.newInfo().setId('note').setText('One row per currency for the selected period. Filter to one currency before summing spend. ROAS is calculated for the whole period.');
  config.setDateRangeRequired(true);
  return config.build();
}
function fields_(){
  const f=cc.getFields();
  f.newDimension().setId('currency').setName('Currency').setType(cc.FieldType.TEXT);
  ['Spend','Conversions','Conversion value','ROAS'].forEach((name,i)=>f.newMetric().setId(['spend','conversions','value','roas'][i]).setName(name).setType(cc.FieldType.NUMBER).setAggregation(i===3?cc.AggregationType.AVG:cc.AggregationType.SUM));
  return f;
}
function getSchema(){return {schema:fields_().build()};}
function getData(req){
  const ids=req.fields.map(f=>f.name);
  const schema=fields_().forIds(ids).build();
  const rows=readAdport_(PropertiesService.getUserProperties().getProperty('key'),{start:req.dateRange.startDate,end:req.dateRange.endDate});
  return {schema:schema,rows:rows.map(row=>({values:schema.map(f=>row[['currency','spend','conversions','value','roas'].indexOf(f.name)+1])}))};
}
function readAdport_(key,period) {
  const response = UrlFetchApp.fetch('https://app.adport.dev/api/v1/tools/report',{
    method:'post',contentType:'application/json',followRedirects:false,muteHttpExceptions:true,
    headers:{Authorization:'Bearer '+key},
    payload:JSON.stringify({level:'account',limit:1000,date_range:period,metrics:['spend','conversions','conversion_value','roas']})
  });
  if(response.getResponseCode() !== 200) throw Error('Adport request failed. Check the project key and connections.');
  const data=JSON.parse(response.getContentText());
  if(!data.summary.complete || data.errors.length || data.warnings.length || data.truncated) throw Error('Incomplete Adport report.');
  const day=data.resolved_date_range.start;
  if(!/^\d{4}-\d\d-\d\d$/.test(day)) throw Error('Invalid report date');
  return data.summary.groups.map(g=>{
    if(!/^[A-Z]{3}$/.test(g.currency)) throw Error('Missing currency');
    return [day,g.currency].concat(['spend','conversions','conversion_value','roas'].map(k=>Number.isFinite(g.metrics[k])?g.metrics[k]:null));
  });
}
