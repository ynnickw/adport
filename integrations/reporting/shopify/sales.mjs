// Shopify Admin GraphQL orders. No customer fields are requested.
export async function sales({start,end},env=process.env) {
  const shop=env.SHOPIFY_SHOP, token=env.SHOPIFY_ADMIN_TOKEN;
  if(!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shop)||!token) throw Error('Configure a myshopify.com host and read_orders token');
  const query='query Orders($filter:String!, $after:String){orders(first:100,query:$filter,after:$after,sortKey:CREATED_AT){nodes{test cancelledAt displayFinancialStatus currentTotalPriceSet{shopMoney{amount currencyCode}}} pageInfo{hasNextPage endCursor}}}';
  const filter="created_at:>='"+start+"T00:00:00Z' created_at:<='"+end+"T23:59:59Z'";
  const result=[];
  let after=null;
  for(let i=0;i<100;i++){
    const r=await fetch('https://'+shop+'/admin/api/2026-10/graphql.json',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),
      headers:{'X-Shopify-Access-Token':token,'Content-Type':'application/json'},body:JSON.stringify({query,variables:{filter,after}})});
    if(!r.ok) throw Error('Shopify HTTP '+r.status);
    const data=await r.json();
    if(data.errors?.length) throw Error('Incomplete Shopify response');
    const {nodes,pageInfo}=data.data.orders;
    for(const order of nodes){
      if(order.test||order.cancelledAt||!['PAID','PARTIALLY_REFUNDED'].includes(order.displayFinancialStatus))continue;
      const {amount,currencyCode}=order.currentTotalPriceSet.shopMoney;
      result.push({currency:currencyCode,amount});
    }
    if(!pageInfo.hasNextPage)return result;
    if(!pageInfo.endCursor || pageInfo.endCursor===after) break;
    after=pageInfo.endCursor;
  }
  throw Error('Incomplete Shopify pagination');
}
