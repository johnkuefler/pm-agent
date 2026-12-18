'use strict';

const axios = require('axios');
const {hash} = require('../runtime/source-attestation');

const normalize = s => String(s || '').trim().toLowerCase().replace(/\s+/g,' ');
const money = value => Number.isFinite(value) && value > 0 && value < 1000000 &&
  Math.round(value * 100) / 100 === value;

// Only inspect the vendor, billing inputs, computed annual cost, status and last
// charge. Card details and account notes must never enter Slack or model context.
function renewalSheet({id, sheetId, tab, token, http = axios}) {
  if (!/^[\w-]{20,}$/.test(id || '') || !Number.isSafeInteger(sheetId) || !/^20\d\d Software$/.test(tab))
    throw Error('Invalid renewal workbook configuration');
  const url = 'https://sheets.googleapis.com/v4/spreadsheets/' + id;
  const options = async () => ({headers:{Authorization:'Bearer ' + await token()}, timeout:8000, maxRedirects:0});
  async function inspect(request) {
    const params = new URLSearchParams({fields:'sheets(properties(sheetId,title,hidden,gridProperties(rowCount)),data(startColumn,rowData(values(userEnteredValue,effectiveValue,dataValidation))))'});
    for (const range of ['A1:A','F1:I','R1:R']) params.append('ranges', "'" + tab + "'!" + range);
    const {data} = await http.get(url, {...await options(), params});
    const sheet = data.sheets?.[0], p = sheet?.properties;
    if (p?.sheetId !== sheetId || p.title !== tab || p.hidden || p.gridProperties.rowCount > 5000)
      throw Error('Unexpected software tab');
    const column = index => sheet.data.find(d => (d.startColumn || 0) === index)?.rowData || [];
    const names = column(0), billing = column(5), posted = column(17);
    const label = cell => normalize(cell?.userEnteredValue?.stringValue);
    if (label(names[0]?.values?.[0]) !== 'tool / subscription' ||
        billing[0]?.values?.map(label).join('|') !== 'monthly|annual|annualized|status' ||
        label(posted[0]?.values?.[0]) !== 'latest posted amount') throw Error('Unexpected renewal headers');
    const words = ' ' + normalize(request).replace(/[^a-z0-9]+/g,' ') + ' ';
    const matches = [];
    names.forEach((row,i) => {
      const name = row.values?.[0]?.userEnteredValue?.stringValue?.trim();
      const needle = normalize(name).replace(/[^a-z0-9]+/g,' ').trim();
      if (i && needle && words.includes(' ' + needle + ' ')) matches.push({name,i});
    });
    if (matches.length !== 1) return null;
    const [{name,i}] = matches;
    const [monthly, annual, total, status] = billing[i]?.values || [];
    const amount = annual?.userEnteredValue?.numberValue;
    const latest = posted[i]?.values?.[0]?.userEnteredValue?.numberValue;
    const formula = total?.userEnteredValue?.formulaValue;
    if (label(status) !== 'active' || monthly?.userEnteredValue || annual?.dataValidation ||
        !money(amount) || !formula || total.effectiveValue?.numberValue !== amount) return null;
    return {name,row:i+1,amount,latest:money(latest) ? latest : null,
      identity:hash([id,sheetId,tab,name,i,formula,latest ?? null])};
  }
  async function apply(review) {
    const {amount,identity,next,row,name} = review;
    if (!money(next) || amount === next) return 'invalid';
    const current = await inspect(name);
    if (current?.identity !== identity || current.amount !== amount || current.row !== row) return 'stale';
    const range = {sheetId,startRowIndex:row-1,endRowIndex:row,startColumnIndex:6,endColumnIndex:7};
    const config = await options();
    // A lost response may still mean a committed edit. Reconcile once, never retry the write.
    try {
      await http.post(url + ':batchUpdate', {requests:[{updateCells:{range,fields:'userEnteredValue',
        rows:[{values:[{userEnteredValue:{numberValue:next}}]}]}}]},config);
    } catch { /* Only a fresh read of both cells counts as success. */ }
    const after = await inspect(name);
    return after?.identity === identity && after.amount === next ? 'verified' : 'unknown';
  }
  return {inspect,apply};
}

module.exports = {renewalSheet,money};
