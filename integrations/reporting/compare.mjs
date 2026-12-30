import {totals} from './apify/report.js';
const source=process.argv[2];
if(!['hubspot','shopify'].includes(source))throw Error('Choose shopify or hubspot');
const {sales}=await import('./'+source+'/sales.mjs');
const reports=await totals(process.env.ADPORT_API_KEY,'yesterday');
if(!reports.length) throw Error('No Adport rows to compare');
const amounts=new Map();
for(const {currency,amount} of await sales(reports[0])){
  if(!/^[A-Z]{3}$/.test(currency)||amount==null||!String(amount).trim()||!Number.isFinite(Number(amount))) throw Error('Missing sales amount or currency');
  amounts.set(currency,(amounts.get(currency)??0)+Number(amount));
}
for(const r of reports){
  const value=amounts.get(r.currency)??0;
  console.log(JSON.stringify({source,start:r.start,end:r.end,currency:r.currency,spend:r.spend,
    salesTotal:Number(value.toFixed(4)),salesToSpend:r.spend>0?Number((value/r.spend).toFixed(4)):null}));
}
