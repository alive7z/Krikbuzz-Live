(function () {
  var t = 'dark';
  try {
    var saved = localStorage.getItem('krikbuzz_theme');
    if (saved === 'dark' || saved === 'light') t = saved;
  } catch (e) {}
  document.documentElement.setAttribute('data-theme', t);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', t === 'dark' ? '#050a12' : '#f5f7fb');
})();
