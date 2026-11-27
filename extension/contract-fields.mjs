const reserved = new Set(['__proto__','constructor','prototype','doc_id','fb_api_req_friendly_name','access_token','fb_dtsg','graphql','api']);
export const fieldName = key => typeof key==='string' && /^\w+$/.test(key) && !reserved.has(key);
const path = value => typeof value==='string' && value.split('.').every(fieldName);
const record = value => value!==null && typeof value==='object' && !Array.isArray(value);

export function validFields(fields) {
  if (!record(fields)) return false;
  return Object.entries(fields).every(([key,node]) => {
    if (!fieldName(key)) return false;
    if (typeof node === 'string') return path(node);
    return record(node) && Object.keys(node).every(name=>['from','list','fields'].includes(name)) &&
      (node.from === undefined || (node.list === undefined && path(node.from))) &&
      (node.list === undefined || path(node.list)) && validFields(node.fields);
  });
}

function read(input, key) {
  return key.split('.').reduce((value, part) =>
    value != null && Object.hasOwn(value,part) ? value[part] : undefined, input);
}

export function mapFields(input, fields) {
  const output = {};
  for (const [key,node] of Object.entries(fields)) {
    if (typeof node === 'string') {
      const value = read(input,node);
      if (value !== undefined) output[key] = value;
    } else if (node.list !== undefined) {
      const values = read(input,node.list);
      if (Array.isArray(values)) output[key] = values.map(item=>mapFields(item,node.fields));
    } else if (node.from !== undefined) {
      const source=read(input,node.from);
      if (source===null) output[key]=null;
      else if (record(source)) output[key]=mapFields(source,node.fields);
    } else {
      output[key] = mapFields(input,node.fields);
    }
  }
  return output;
}
