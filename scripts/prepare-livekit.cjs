'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const dist=path.dirname(require.resolve('livekit-client')),source=path.join(dist,'livekit-client.umd.js'),root=path.join(__dirname,'..'),target=path.join(root,'vendor');
const bytes=fs.readFileSync(source),hash=crypto.createHash('sha256').update(bytes).digest('hex');
if(hash!=='d82d9d2075fd0b0dfb28d3f00f2e6149932f2f04289f00c29f0bbb18cc246eac')throw Error('LIVEKIT_BROWSER_PACKAGE_INTEGRITY');
fs.mkdirSync(target,{recursive:true});fs.writeFileSync(path.join(target,'livekit-client-2.26.3.umd.js'),bytes);fs.copyFileSync(path.join(dist,'../LICENSE'),path.join(target,'LIVEKIT-LICENSE'));
console.log('PINNED_LIVEKIT_BROWSER_ASSET_VERIFIED');
