// Inventory identifiers are independent of labels and of the old storage layout.
// Source names: js/baz-handover-parts.js (처리 결과 등록 → 교체품).
export const excludedParts = Object.freeze(['없음', '재체결', '내부 세척', '대체장비입고']);
export const partKey = name => String(name ?? '').normalize('NFC').replace(/\s+/gu, '').toLowerCase();

// code, exact Handover selection, category, other explicit names.
const parts = [
  ['FS', "Foot-SW Ass'y", '풋스위치', ['풋스위치신형', '풋스위치']],
  ['FS-CBL', 'Foot-SW cable', '풋스위치'],
  ['FS-CONN', 'Foot-SW Connector(장비)', '풋스위치', ['풋스위치 커넥터(장비쪽)', 'Foot Switch Connector(F)']],
  ['CRADLE', 'Cradle (거치대)', '핸드피스', ['핸드피스 거치대', "HP-Cradle Ass'y(거치대)", 'HP 거치대']],
  ['PWR-CBL', 'Power Cable', '전원', ['장비 파워 케이블']],
  ['PERM', 'Perm-Holder', '기구'],
  ['PWR-KEY', 'Power Key', '전원'],
  ['TOP', "Top Cover Ass'y", '기구'],
  ['MAIN', 'Main Board', '전장'],
  ['RFID', 'RFID Module', '전장'],
  ['LCD', "LCD + Raspberry Pi Ass'y", '전장'],
  ['SD', 'SD Card', '전장'],
  ['HP-SD', 'HP / SD Card', '전장', ['HP · SD Card']],
  ['SW', 'On / Off Swich', '전원', ['On · Off Swich']],
  ['KEY', 'On / Off Key', '전원', ['On · Off Key']],
  ['EMG', 'Emergency Switch', '전원'],
  ['PWR-AD', 'Power Adaptor', '전원'],
  ['TANK', 'Water Tank', '기구'],
  ['PUMP', 'Water Pump', '기구'],
  ['CASTER', 'Caster', '기구'],
  ['ARM', 'Arm', '기구'],
  ['ARM-HOLDER', 'Arm Holder', '기구'],
  ['AC', 'AC Cord', '전원'],
  ['NOZZLE', 'Nozzle', '소모품'],
  ['SPANNER', 'Nozzle Spanner', '공구'],
  ['BUSH', 'Bush Bobbin', '기구'],
  ['SPRING', 'Spring', '기구'],
  ['DAMPER', 'Damper', '기구'],
  ['SPACER', 'Spacer', '기구'],
  ['BOLT-H', 'Wrench Bolt (수평)', '기구'],
  ['BOLT-V', 'Wrench Bolt (수직)', '기구'],
  ['ADAPTOR', 'Adaptor', '기구'],
  ['HOLDER', 'Holder', '기구'],
  ['TANK-ASSY', "Water tank Ass'y", '기구'],
  ['RFID-ASSY', "RFID Module A'ssy", '전장'],
  ['FAN', 'Fan', '전장']
];

export function initialCatalog() {
  const items = [], variants = [];
  function item(code, name, category, aliases = [], serial = false) {
    const base = {
      id: 'item-' + code, code, name, category, unit: 'EA', aliases: [...aliases],
      serial, returnable: serial, csEnabled: true, active: true
    };
    items.push(base);
    return (condition, version = '', legacyName = name) => {
      const sku = [code, condition, version].filter(Boolean).join('-');
      variants.push({id: 'v-' + sku, itemId: base.id, sku, condition, version, legacyName, active: true});
    };
  }
  const hp = item('HP', "Handpiece Ass'y", '핸드피스', ['핸드피스'], true);
  for (const condition of ['NEW', 'REPAIR']) {
    for (const version of ['1.0', '1.0.1', '1.1', '1.2', '1.2.1', '1.2.2']) hp(condition, version);
  }
  for (const [code, name, category, aliases] of parts) {
    const add = item(code, name, category, aliases);
    add('NEW');
    if (code === 'FS') add('REPAIR', '', "Foot-SW Ass'y (Repair)");
  }
  const piston = item('PISTON', 'Piston', '기구');
  for (const version of ['1.0', '1.1', '1.2']) piston('NEW', version, 'Piston (V ' + version + ')');
  const plunger = item('PLUNGER', 'Plunger', '기구');
  for (const version of ['1.2.1', '1.2.2']) plunger('NEW', version, 'Plunger (V ' + version + ')');
  // Similar spellings are separate inventory identities until physically verified.
  item('PLUNGER-ALT', 'Plunger(1.2.1)', '기구')('NEW', '1.2.1');
  item('SPRING-V', 'Spring (버전형)', '기구')('NEW', '1.0', 'Spring(1.0)');
  const adaptor = item('ADAPTOR-V', 'Adaptor (버전형)', '기구');
  for (const version of ['1.0', '1.1']) adaptor('NEW', version, 'Adaptor(' + version + ')');
  return {items, variants};
}

// Keep the exact CS option (including version spelling) separate from the
// stock identity. An administrator's own name takes priority after a rename.
const presetNames=new Map(initialCatalog().items.map(i=>[i.id,i.name]));
export function replacementText(item,v){
  const preset=item&&presetNames.get(item.id)===item.name;
  const name=(preset&&v?.legacyName)||item?.name||v?.sku||'미확인 품목';
  const condition=({NEW:'신품',REPAIR:'Repair',STANDARD:'일반'})[v?.condition];
  const detail=[condition==='Repair'&&name.endsWith('(Repair)')?'':condition,
    v?.version&&name.endsWith(v.version+')')?'':v?.version].filter(Boolean).join(' · ');
  return {name,detail,full:detail?name+' · '+detail:name};
}

// Never pick the first candidate for an ambiguous label, e.g. generic HP without an SN.
export function lookupLegacy(items, variants, rawName, condition, version) {
  const key = partKey(rawName);
  if (!key || excludedParts.some(label => partKey(label) === key)) return [];
  const active = new Map(items.filter(i => i.active && i.csEnabled).map(i => [i.id, i]));
  const candidates = variants.filter(v => active.has(v.itemId) && v.active);
  const exact = candidates.filter(v => partKey(v.legacyName) === key);
  const matches = exact.length ? exact : candidates.filter(v => {
    const i = active.get(v.itemId);
    return [i.name, ...i.aliases].some(name => partKey(name) === key);
  });
  return matches.filter(v => (!condition || v.condition === condition) && (!version || v.version === version));
}
