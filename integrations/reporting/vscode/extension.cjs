const v = require('vscode');
exports.activate = context => {
  const event = new v.EventEmitter();
  const refresh = () => event.fire(undefined);
  const item = title => new v.TreeItem(title);
  const register = (name, fn) => context.subscriptions.push(v.commands.registerCommand('adport.'+name,fn));
  context.subscriptions.push(event,v.window.registerTreeDataProvider('adport.spend',{
    onDidChangeTreeData:event.event,getTreeItem: x=>x,
    async getChildren(){
      const key = await context.secrets.get('key');
      if (!key) return [Object.assign(item('Connect a read-only project'),{command:{command:'adport.key',title:'Connect'}})];
      try {
        const {totals}=await import('./report.mjs');
        const rows=await totals(key,'yesterday');
        if (key !== await context.secrets.get('key')) return [];
        return rows.length ? rows.map(x=>{
          const row=item(x.currency+' '+(x.spend??'N/A'));
          row.description='ROAS '+(x.roas??'N/A')+' · Conversions '+(x.conversions??'N/A');
          row.tooltip=x.start+' UTC · '+row.label+' · '+row.description;
          return row;
        }) : [item('No spend reported')];
      } catch { return [item('Report unavailable. Check your key and connections.')]; }
    }
  }));
  register('key',async()=>{
    const key=await v.window.showInputBox({password:true,prompt:'Adport tools:read key for this editor profile across all folders'});
    if(key?.trim()){ await context.secrets.store('key',key.trim());refresh(); }
  });
  register('clear',async()=>{await context.secrets.delete('key');refresh();});
  register('refresh',refresh);
  register('review',()=>v.env.openExternal(v.Uri.parse('https://app.adport.dev/dashboard/approvals')));
};
