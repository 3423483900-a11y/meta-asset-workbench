(function () {
  var t = document.body.innerText || '';
  var dialogs = [].slice.call(document.querySelectorAll('[role=dialog]')).map(function (d) {
    return (d.innerText || '').replace(/\s+/g, ' ').slice(0, 40);
  });
  return JSON.stringify({
    url: location.href,
    empty: t.indexOf('未添加任何公共主页') >= 0,
    pageName: t.indexOf('Khổng') >= 0,
    claimWord: t.indexOf('认领') >= 0,
    toast: (document.body.innerText.match(/已添加到|已认领|认领成功|成功/g) || []).slice(0, 5),
    dialogs: dialogs
  });
})()
