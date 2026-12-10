// In-page locator resolver. It walks a list of CSS/role steps from a root set
// (starting at the document) and returns the matched elements. Kept as a string
// so it can run inside Runtime.evaluate without any injected globals.
export const RESOLVE_SRC = `(function(){
  var SUPPORTED = {button:1,link:1,option:1,textbox:1,checkbox:1,radio:1,combobox:1,searchbox:1,
    menuitem:1,menuitemcheckbox:1,menuitemradio:1,tab:1,tablist:1,tabpanel:1,treeitem:1,tree:1,treegrid:1,
    listitem:1,list:1,row:1,rowgroup:1,cell:1,gridcell:1,columnheader:1,rowheader:1,table:1,grid:1,
    heading:1,img:1,dialog:1,alertdialog:1,alert:1,status:1,menu:1,menubar:1,toolbar:1,radiogroup:1,
    switch:1,slider:1,spinbutton:1,progressbar:1,separator:1,group:1,region:1,banner:1,contentinfo:1,
    complementary:1,navigation:1,main:1,form:1,search:1,article:1,figure:1,note:1,definition:1,term:1,
    mark:1,time:1,tooltip:1,document:1,application:1,none:1,presentation:1};
  function labelText(el){
    if(el.labels){var s='';for(var i=0;i<el.labels.length;i++){s+=' '+el.labels[i].textContent;}if(s.trim())return s.trim();}
    if(el.id){var ls=document.querySelectorAll('label[for]');for(var k=0;k<ls.length;k++){if(ls[k].getAttribute('for')===el.id)return (ls[k].textContent||'').trim();}}
    for(var p=el.parentElement;p;p=p.parentElement){if(p.tagName&&p.tagName.toLowerCase()==='label'){return (p.textContent||'').trim();}}
    return '';
  }
  function nameOf(el){
    // Accessible-name order: aria-labelledby, aria-label, native label / value /
    // placeholder for form controls, title, then text content.
    var lb=el.getAttribute&&el.getAttribute('aria-labelledby');
    if(lb){var j=lb.split(/\\s+/).map(function(id){var n=document.getElementById(id);return n?n.textContent:'';}).join(' ').trim();if(j)return j;}
    var a=el.getAttribute&&el.getAttribute('aria-label');
    if(a)return a.trim();
    var tag=el.tagName?el.tagName.toLowerCase():'';
    if(tag==='input'||tag==='textarea'||tag==='select'){
      var lt=labelText(el);if(lt)return lt;
      var ty=(el.type||'').toLowerCase();
      if(tag==='input'&&(ty==='submit'||ty==='button'||ty==='reset')){var v=el.getAttribute('value');if(v!==null)return v;}
      if(tag==='input'&&ty==='image'){var alt=el.getAttribute('alt');if(alt)return alt;}
      var ph=el.getAttribute('placeholder');if(ph)return ph;
    }
    var title=el.getAttribute&&el.getAttribute('title');if(title)return title;
    return (el.textContent||'').trim();
  }
  function roleOf(el){
    var r = el.getAttribute && el.getAttribute('role');
    if (r) return r;
    var t = el.tagName ? el.tagName.toLowerCase() : '';
    if (t === 'button') return 'button';
    if (t === 'a' && el.hasAttribute('href')) return 'link';
    if (t === 'option') return 'option';
    if (t === 'select') return 'combobox';
    if (t === 'textarea') return 'textbox';
    if (t === 'input') {
      var ty = (el.type || '').toLowerCase();
      if (ty === 'submit' || ty === 'button' || ty === 'reset') return 'button';
      if (ty === 'checkbox') return 'checkbox';
      if (ty === 'radio') return 'radio';
      if (ty === 'search') return 'searchbox';
      return 'textbox';
    }
    return '';
  }
  function isHidden(el){
    for(var n=el;n&&n.nodeType===1;n=n.parentElement){
      if(n.hasAttribute&&n.hasAttribute('hidden'))return true;
      if(n.getAttribute&&n.getAttribute('aria-hidden')==='true')return true;
      var s=getComputedStyle(n);
      if(s&&(s.display==='none'||s.visibility==='hidden'))return true;
    }
    return false;
  }
  function allUnder(root){
    var scope = (root === document) ? document : root;
    return Array.prototype.slice.call(scope.querySelectorAll('*'));
  }
  return function(steps, hasText, index){
    var pool = [document];
    for (var s = 0; s < steps.length; s++) {
      var step = steps[s];
      if (step.kind === 'role' && !SUPPORTED[step.role]) throw new Error('locator: unsupported role "' + step.role + '"');
      var next = [];
      for (var p = 0; p < pool.length; p++) {
        var root = pool[p];
        var cand;
        if (step.kind === 'css') {
          var scope2 = (root === document) ? document : root;
          cand = Array.prototype.slice.call(scope2.querySelectorAll(step.selector));
        } else {
          cand = allUnder(root).filter(function(el){ return roleOf(el) === step.role && !isHidden(el); });
          if (step.name !== undefined) {
            cand = cand.filter(function(el){ var n = nameOf(el); return step.exact ? n === step.name : n.toLowerCase().indexOf(String(step.name).toLowerCase()) >= 0; });
          }
        }
        next = next.concat(cand);
      }
      pool = next;
    }
    var seen = [], out = [];
    pool.forEach(function(el){ if (seen.indexOf(el) < 0) { seen.push(el); out.push(el); } });
    if (hasText !== null && hasText !== undefined) out = out.filter(function(el){ return (el.textContent || '').indexOf(hasText) >= 0; });
    if (index !== null && index !== undefined) return [out[index]].filter(Boolean);
    return out;
  };
})()`;

export type LocatorStep =
  | { kind: 'css'; selector: string }
  | { kind: 'role'; role: string; name?: string; exact?: boolean };
