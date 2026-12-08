'use strict';
// A single uploadable HTML file for the existing static website. No external dependencies.
const fs=require('node:fs'),path=require('node:path');
let html=fs.readFileSync(path.join(__dirname,'index.html'),'utf8');
for(const file of ['core.js','selection.js','candle_cache.js','paper.js','storage.js','observer.js','app.js','forward_ui.js']){
  const script=fs.readFileSync(path.join(__dirname,file),'utf8').replace(/<\/script/gi,'<\\/script');
  html=html.replace(`<script src="${file}" defer></script>`,`<script defer>\n${script}\n</script>`);
}
// Inlined scripts must run after the DOM has been constructed (defer has no effect inline).
const scripts=[];html=html.replace(/<script defer>[\s\S]*?<\/script>/g,s=>{scripts.push(s.replace('<script defer>','<script>'));return '';});
html=html.replace('</body>',scripts.join('\n')+'\n</body>');
const target=path.join(__dirname,'mobile.html');fs.writeFileSync(target,html);
console.log(target);
