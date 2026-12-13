(function () {
  var dlgs = [].slice.call(document.querySelectorAll('[role=dialog]'));
  var dlg = dlgs.filter(function (d) { return /请检查你的邮箱/.test(d.innerText || ''); })[0];
  if (!dlg) return JSON.stringify({ found: false, dialogs: dlgs.map(function (d) { return (d.innerText || '').slice(0, 12); }) });
  var inputs = [].slice.call(dlg.querySelectorAll('input')).filter(function (i) {
    return i.offsetParent !== null && !i.disabled && i.type !== 'checkbox';
  });
  var cont = [].slice.call(dlg.querySelectorAll('div[role=button], button')).filter(function (b) {
    return b.offsetParent !== null && b.innerText && b.innerText.trim() === '继续';
  });
  return JSON.stringify({ found: true, inputs: inputs.length, labels: inputs.map(function (i) { return i.getAttribute('aria-label') || i.type; }), contButtons: cont.length });
})()
