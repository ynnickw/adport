function onInstall() { onOpen(); }
function onOpen() {
  SpreadsheetApp.getUi().createAddonMenu()
    .addItem('Connect a project', 'connectAdport')
    .addItem('Refresh yesterday', 'refreshAdport')
    .addItem('Schedule daily refresh', 'scheduleAdport')
    .addItem('Disconnect and stop refresh', 'disconnectAdport').addToUi();
}
function connectAdport() {
  const ui = SpreadsheetApp.getUi();
  const result = ui.prompt('Adport', 'Enter a tools:read key. Everyone with access to this spreadsheet can see the totals. Use a private sheet.', ui.ButtonSet.OK_CANCEL);
  if (result.getSelectedButton() !== ui.Button.OK) return;
  const key = result.getResponseText().trim();
  if (!key) throw Error('Missing key');
  const id = SpreadsheetApp.getActive().getId();
  UserStore_().setProperty(id, key);
}
function UserStore_() { return PropertiesService.getUserProperties(); }
function removeSchedule_(id) {
  const store = UserStore_();
  const timer = store.getProperty('timer-'+id);
  if (timer) {
    ScriptApp.getProjectTriggers().filter(t => t.getUniqueId() === timer).forEach(t => ScriptApp.deleteTrigger(t));
  }
  // Also clear target IDs left by schedules replaced in earlier versions.
  for (const key of store.getKeys()) {
    if (key.startsWith('target-') && store.getProperty(key) === id) store.deleteProperty(key);
  }
  store.deleteProperty('timer-'+id);
}
function disconnectAdport() {
  const id = SpreadsheetApp.getActive().getId();
  removeSchedule_(id);
  UserStore_().deleteProperty(id);
}
function scheduleAdport() {
  const id = SpreadsheetApp.getActive().getId();
  refreshAdport();
  removeSchedule_(id);
  const t = ScriptApp.newTrigger('refreshAdport').timeBased().everyDays(1).atHour(9).inTimezone('Etc/UTC').create();
  UserStore_().setProperty('timer-'+id, t.getUniqueId());
  UserStore_().setProperty('target-'+t.getUniqueId(),id);
}
function refreshAdport(e) {
  const id = e && e.triggerUid ? UserStore_().getProperty('target-'+e.triggerUid) : SpreadsheetApp.getActive().getId();
  const key = id && UserStore_().getProperty(id);
  if (!key) throw Error('Connect Adport first.');
  const groups = readAdport_(key,'yesterday');
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const book = SpreadsheetApp.openById(id);
    const sheet = book.getSheetByName('Adport daily') || book.insertSheet('Adport daily');
    const header = ['UTC date','Currency','Spend','Conversions','Conversion value','ROAS'];
    if (!sheet.getLastRow()) sheet.appendRow(header);
    const values = sheet.getDataRange().getDisplayValues();
    if (JSON.stringify(values[0]) !== JSON.stringify(header)) throw Error('Use an empty Adport daily tab.');
    groups.forEach(row => {
      const i = values.findIndex(v => v[0] === row[0] && v[1] === row[1]);
      const n = i < 0 ? sheet.getLastRow()+1 : i+1;
      sheet.getRange(n,1).setNumberFormat('@');
      sheet.getRange(n,1,1,6).setValues([row]);
    });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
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
