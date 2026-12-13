(function () {
  var ds = document.querySelectorAll('[role=dialog]');
  var a = [];
  for (var i = 0; i < ds.length; i++) {
    a.push(ds[i].getAttribute('aria-label') || ds[i].innerText.replace(/\s+/g, ' ').slice(0, 24));
  }
  var inputs = document.querySelectorAll('input');
  var ins = [];
  for (var j = 0; j < inputs.length; j++) {
    if (inputs[j].offsetParent !== null) {
      ins.push(inputs[j].getAttribute('aria-label') || inputs[j].type);
    }
  }
  return JSON.stringify({ t: document.title, u: location.href, d: a, i: ins });
})()
