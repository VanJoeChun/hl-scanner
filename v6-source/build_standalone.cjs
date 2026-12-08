'use strict';
// A single uploadable HTML file for the existing static website. No external dependencies.
const fs=require('node:fs'),path=require('node:path');
let html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
for(const file of ['core.js','selection.js','timing.js','risk.js','risk_ui.js','candle_cache.js','paper.js','storage.js','comparison.js','observer.js','app.js','forward_ui.js']){
  const script=fs.readFileSync(path.join(__dirname,file),'utf8').replace(/<\/script/gi,'<\\/script');
  html=html.replace(`<script src="${file}" defer></script>`,`<script defer>\n${script}\n</script>`);
}
// Inlined scripts must run after the DOM has been constructed (defer has no effect inline).
const scripts=[];html=html.replace(/<script defer>[\s\S]*?<\/script>/g,s=>{scripts.push(s.replace('<script defer>','<script>'));return '';});
html=html.replace('</body>',scripts.join('\n')+'\n</body>');
// This single file is published at the repository root, unlike the modular /v6/ page.
// Absolute archive links also work when the standalone file is previewed under /v6/.
for(const [from,to] of Object.entries({'../v3/index.html':'https://vanjoechun.github.io/hl-scanner/v3/','../v2/index.html':'https://vanjoechun.github.io/hl-scanner/v2/','../index.html':'https://vanjoechun.github.io/hl-scanner/original/'}))html=html.replaceAll(`href="${from}"`,`href="${to}"`);
const target=path.join(__dirname,'mobile.html');fs.writeFileSync(target,html);
console.log(target);
