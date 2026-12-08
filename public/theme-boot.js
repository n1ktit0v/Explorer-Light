try {
  var t = localStorage.getItem('42-coin-explorer-color-theme');
  var d = document.documentElement;
  var c = t === 'dark' ? 'dark' : 'light';
  d.dataset.layoutTheme = 'new';
  d.dataset.colorTheme = c;
  d.style.background = c === 'dark' ? '#0d141b' : '#ffffff';
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.content = c === 'dark' ? '#14211b' : '#ffffff';
} catch (e) {
  var d = document.documentElement;
  d.dataset.layoutTheme = 'new';
  d.dataset.colorTheme = 'light';
  d.style.background = '#ffffff';
}
