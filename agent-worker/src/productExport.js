const decoder=new TextDecoder("utf-8",{fatal:true});
function u16(b,o){return b[o]|(b[o+1]<<8)}
function u32(b,o){return (b[o]|(b[o+1]<<8)|(b[o+2]<<16)|(b[o+3]<<24))>>>0}
export async function verifyProductZip(input){
 const b=input instanceof Uint8Array?input:new Uint8Array(input);
 if(b.length<300||b.length>25*1024*1024)throw new Error("PRODUCT_EXPORT_SIZE_INVALID");
 const min=Math.max(0,b.length-65557);let e=-1;for(let i=b.length-22;i>=min;i--){if(u32(b,i)===0x06054b50){e=i;break}}
 if(e<0)throw new Error("PRODUCT_EXPORT_ZIP_DIRECTORY_MISSING");
 const disk=u16(b,e+4),cdisk=u16(b,e+6),dn=u16(b,e+8),n=u16(b,e+10),sz=u32(b,e+12),off=u32(b,e+16),comment=u16(b,e+20);
 if(disk||cdisk||dn!==n||n===0xffff||off===0xffffffff||sz===0xffffffff||e+22+comment!==b.length||off+sz!==e)throw new Error("PRODUCT_EXPORT_ZIP_LAYOUT_INVALID");
 const names=new Set();let p=off,readme=false,cover=false,count=0;
 for(let i=0;i<n;i++){
  if(p+46>e||u32(b,p)!==0x02014b50)throw new Error("PRODUCT_EXPORT_ZIP_ENTRY_INVALID");
  const flags=u16(b,p+8),method=u16(b,p+10),cs=u32(b,p+20),us=u32(b,p+24),nl=u16(b,p+28),el=u16(b,p+30),cl=u16(b,p+32),lo=u32(b,p+42),next=p+46+nl+el+cl;
  if(next>e||!nl||(flags&1)||![0,8].includes(method)||cs===0xffffffff||us===0xffffffff||lo===0xffffffff)throw new Error("PRODUCT_EXPORT_ZIP_ENTRY_UNSUPPORTED");
  let name;try{name=decoder.decode(b.subarray(p+46,p+46+nl))}catch{throw new Error("PRODUCT_EXPORT_ZIP_FILENAME_INVALID")}
  if(name.startsWith("/")||name.includes("\\")||name.split("/").includes("..")||names.has(name))throw new Error("PRODUCT_EXPORT_ZIP_PATH_INVALID");names.add(name);
  if(lo+30>off||u32(b,lo)!==0x04034b50)throw new Error("PRODUCT_EXPORT_ZIP_LOCAL_HEADER_INVALID");
  const lnl=u16(b,lo+26),lel=u16(b,lo+28),ds=lo+30+lnl+lel;
  if(ds+cs>off||lnl!==nl)throw new Error("PRODUCT_EXPORT_ZIP_DATA_INVALID");
  let local;try{local=decoder.decode(b.subarray(lo+30,lo+30+lnl))}catch{throw new Error("PRODUCT_EXPORT_ZIP_FILENAME_INVALID")}
  if(local!==name)throw new Error("PRODUCT_EXPORT_ZIP_NAME_MISMATCH");
  if(!name.endsWith("/")){if(us<=0)throw new Error("PRODUCT_EXPORT_EMPTY_FILE");if(name==="README.md"){readme=true;if(us<40)throw new Error("PRODUCT_EXPORT_README_INVALID")}if(name==="product/cover.jpg"){cover=true;if(us<1000)throw new Error("PRODUCT_EXPORT_COVER_INVALID")}if(name.startsWith("product/")&&name!=="product/cover.jpg")count++}
  p=next;
 }
 if(p!==e||!readme||!cover||count<2)throw new Error("PRODUCT_EXPORT_PACKAGE_INCOMPLETE");
 const d=new Uint8Array(await crypto.subtle.digest("SHA-256",b));
 return {sha256:Array.from(d,x=>x.toString(16).padStart(2,"0")).join(""),sizeBytes:b.length,zipEntryCount:n,productFileCount:count,hasReadme:readme,hasCover:cover};
}