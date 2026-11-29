// Pure and serializable so CLI and the existing local Node bridge share validation.
export function decodeCheckpoint(json) {
  if(typeof json!=='string')throw Error('Checkpoint JSON must be a string');
  let bytes=0;
  for(let i=0;i<json.length;i++){
    const c=json.charCodeAt(i);
    if(c<0x80)bytes++;else if(c<0x800)bytes+=2;
    else if(c>=0xd800&&c<=0xdbff&&json.charCodeAt(i+1)>=0xdc00&&json.charCodeAt(i+1)<=0xdfff){bytes+=4;i++;}
    else bytes+=3;
    if(bytes>262144)throw Error('Checkpoint exceeds 256KiB; store a file reference instead');
  }
  let record;try{record=JSON.parse(json);}catch{throw Error('Checkpoint JSON is invalid');}
  if(!record||typeof record!=='object'||Array.isArray(record))throw Error('Checkpoint must be an object');
  for(const key of ['stage','event'])if(typeof record[key]!=='string'||!record[key].trim())throw Error('Checkpoint '+key+' must be a nonempty string');
  if(typeof record.at!=='string'||!Number.isFinite(Date.parse(record.at)))throw Error('Checkpoint at must be a valid timestamp string');
  const forbidden=new Set(['cookie','cookies','setcookie','headers','requestheaders','responseheaders','authorization','password','passwd','rawtooloutput','rawresponse','rawmcpresponse','structuredcontent']);
  const inspect=value=>{
    if(!value||typeof value!=='object')return;
    if(Array.isArray(value)){for(const item of value)inspect(item);return;}
    if(['image','audio','resource'].includes(value.type))throw Error('Raw tool media payloads are not checkpoint records');
    if(Array.isArray(value.content)&&value.content.some(x=>x&&typeof x==='object'&&typeof x.type==='string'))throw Error('Raw MCP responses are not checkpoint records');
    for(const [key,child]of Object.entries(value)){
      if(forbidden.has(key.toLowerCase().replace(/[^a-z0-9]/g,'')))throw Error('Credential, header or raw tool fields are not permitted in checkpoints');
      inspect(child);
    }
  };
  inspect(record);return record;
}
