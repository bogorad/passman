// In-page locator resolver. It walks a list of CSS/role steps from a root set
// (starting at the document) and returns the matched elements. Kept as a string
// so it can run inside Runtime.evaluate without any injected globals.
export const RESOLVE_SRC = `(function(){
  function nameOf(el){
    var a = el.getAttribute && el.getAttribute('aria-label');
    if (a) return a.trim();
    var lb = el.getAttribute && el.getAttribute('aria-labelledby');
    if (lb) {
      var joined = lb.split(/\\s+/).map(function(id){var n=document.getElementById(id);return n?n.textContent:'';}).join(' ').trim();
      if (joined) return joined;
    }
    return (el.textContent || '').trim();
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
      if (ty === 'password') return 'textbox';
      return 'textbox';
    }
    return '';
  }
  function allUnder(root){
    var scope = (root === document) ? document : root;
    return Array.prototype.slice.call(scope.querySelectorAll('*'));
  }
  return function(steps, hasText, index){
    var pool = [document];
    for (var s = 0; s < steps.length; s++) {
      var step = steps[s];
      var next = [];
      for (var p = 0; p < pool.length; p++) {
        var root = pool[p];
        var cand;
        if (step.kind === 'css') {
          var scope2 = (root === document) ? document : root;
          cand = Array.prototype.slice.call(scope2.querySelectorAll(step.selector));
        } else {
          cand = allUnder(root).filter(function(el){ return roleOf(el) === step.role; });
          if (step.name !== undefined) {
            cand = cand.filter(function(el){ var n = nameOf(el); return step.exact ? n === step.name : n.indexOf(step.name) >= 0; });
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
