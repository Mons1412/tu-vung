const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { orderedIndices, readWordAtPoint, isReadingWord, shouldScroll } = require('../reading-mobile-select.js');

function mock() {
  const listeners = new Map();
  const register = (key, cb) => listeners.set(key,[...(listeners.get(key)||[]),cb]);
  const fire = (key, event) => (listeners.get(key)||[]).forEach(cb=>cb(event));
  const words = ['Sleep','is','essential','for','our','health'].map((txt,i)=>{
    const classes=new Set(['r-word']);
    const el = {textContent:txt,classList:{contains:k=>classes.has(k),add:k=>classes.add(k),remove:k=>classes.delete(k)},
      getBoundingClientRect:()=>({left:i*50,right:i*50+45,top:0,bottom:36})};
    el.closest=k=>k==='.r-word'?el:null;
    return el;
  });
  const selection = {ranges:[],removeAllRanges(){this.ranges=[];},addRange(range){this.ranges.push(range);}};
  const classes=new Set();
  const ancestor = {addEventListener:(key,cb)=>register('ancestor:'+key,cb)};
  const content = {dataset:{},parentElement:ancestor,
    classList:{add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)},
    contains:w=>words.includes(w),querySelectorAll:s=>{assert.equal(s,'.r-word');return words;},
    addEventListener:(key,cb)=>register('content:'+key,cb),releasePointerCapture() {}};
  const doc={getElementById:key=>key==='reading-content-area'?content:null,
    addEventListener:(key,cb)=>register('document:'+key,cb),
    dispatchEvent:e=>fire('document:'+e.type,e),
    elementFromPoint:(x,y)=>words.find(w=>{const b=w.getBoundingClientRect();return x>=b.left&&x<=b.right&&y>=b.top&&y<=b.bottom;})||null,
    createRange:()=>({setStartBefore(w){this.start=w;},setEndAfter(w){this.end=w;}})};
  const browser = {ontouchstart:null,matchMedia:()=>({matches:true}),getSelection:()=>selection};
  const code=fs.readFileSync(path.join(__dirname,'../reading-mobile-select.js'),'utf8');
  vm.runInNewContext(code,{window:browser,document:doc,console,Event:class Event{constructor(type){this.type=type;}}});
  function touch(type,index,opts={}){
    const t={identifier:1,clientX:opts.x??(index*50+20),clientY:opts.y??18};
    const event={changedTouches:[t],touches:['touchend','touchcancel'].includes(type)?[]:[t],
      target:words[index],cancelable:true,prevented:false,preventDefault(){this.prevented=true;}};
    fire('content:'+type,event);return event;
  }
  function click(index){const ev={target:words[index],prevented:false,stopped:false,
    preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},stopImmediatePropagation(){this.stopped=true;}};
    fire('ancestor:click',ev);return ev;}
  return {words,selection,content,touch,click,doc,fire};
}

test('ordered endpoints validate bounds and allow right-to-left',()=>{
  assert.deepEqual(orderedIndices(5,0,6),[0,5]);
  assert.deepEqual(orderedIndices(1,3,6),[1,3]);
  assert.equal(orderedIndices(0,6,6),null);
  assert.equal(orderedIndices(-1,2,6),null);
});
test('hit test only includes words within Reading, punctuation can hit nearest',()=>{
  const d=mock();assert.equal(isReadingWord(d.words[0],d.content),true);
  assert.equal(readWordAtPoint(d.doc,d.content,d.words,20,18,null),d.words[0]);
  assert.equal(readWordAtPoint(d.doc,d.content,d.words,400,18,null),null);
});
test('vertical-first gestures are classified as scroll',()=>{
  assert.equal(shouldScroll(2,20),true);
  assert.equal(shouldScroll(40,5),false);
  assert.equal(shouldScroll(5,5),false);
});
test('no manual toggle: just tap and release keeps normal word click',()=>{
  const d=mock();let translated=0;d.doc.addEventListener('selectionchange',()=>translated++);
  assert.equal(d.content.dataset.vocaminiSwipeReady,'1');
  assert.equal(d.doc.getElementById('reading-mobile-select-toggle'),null);
  assert.equal(d.touch('touchstart',2).prevented,false);
  assert.equal(d.touch('touchend',2).prevented,false);
  assert.equal(translated,0);
  assert.equal(d.selection.ranges.length,0);
  assert.equal(d.click(2).prevented,false);
});
test('drag across words paints but translates only once on release',()=>{
  const d=mock();let translated=0;d.doc.addEventListener('selectionchange',()=>translated++);
  d.touch('touchstart',0);
  const move=d.touch('touchmove',3);
  assert.equal(move.prevented,true);
  assert.equal(d.words[3].classList.contains('reading-mobile-select-preview'),true);
  assert.equal(translated,0);
  assert.equal(d.selection.ranges.length,0);
  d.touch('touchend',5);
  assert.equal(translated,1);
  assert.equal(d.selection.ranges[0].start,d.words[0]);
  assert.equal(d.selection.ranges[0].end,d.words[5]);
  assert.equal(d.words[3].classList.contains('reading-mobile-select-preview'),false);
  assert.equal(d.click(0).prevented,true);
});
test('right-to-left swipe selects same text range',()=>{
  const d=mock();d.touch('touchstart',5);d.touch('touchmove',3);d.touch('touchend',0);
  assert.equal(d.selection.ranges[0].start,d.words[0]);
  assert.equal(d.selection.ranges[0].end,d.words[5]);
});
test('vertical swipe does not create translation or block scrolling',()=>{
  const d=mock();let translated=0;d.doc.addEventListener('selectionchange',()=>translated++);
  d.touch('touchstart',2);
  const e=d.touch('touchmove',3,{x:120,y:110});
  assert.equal(e.prevented,false);
  d.touch('touchend',3,{x:120,y:110});
  assert.equal(translated,0);
  assert.equal(d.content.classList.contains('reading-mobile-dragging'),false);
});
test('touchcancel never commits translation',()=>{
  const d=mock();let translated=0;d.doc.addEventListener('selectionchange',()=>translated++);
  d.touch('touchstart',0);d.touch('touchmove',4);d.touch('touchcancel',4);
  assert.equal(translated,0);
  assert.equal(d.content.classList.contains('reading-mobile-dragging'),false);
});
test('ordinary tap after drag still works',()=>{
  const d=mock();d.touch('touchstart',0);d.touch('touchmove',4);d.touch('touchend',4);
  d.touch('touchstart',2);d.touch('touchend',2);
  assert.equal(d.click(2).prevented,false);
});
test('CSS supports vertical scrolling and never needs a toggle',()=>{
  const css=fs.readFileSync(path.join(__dirname,'../reading-mobile-select.css'),'utf8');
  assert.match(css,/touch-action:\s*pan-y/);
  assert.doesNotMatch(css,/touch-action:\s*none/);
  assert.match(css,/reading-mobile-dragging/);
  assert.match(css,/reading-mobile-select-preview/);
});
