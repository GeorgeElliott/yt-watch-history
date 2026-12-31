const manifest = chrome.runtime.getManifest();
document.getElementById('version-number').textContent = manifest.version;
const reportVersionEl = document.getElementById('report-version-number');
if (reportVersionEl) reportVersionEl.textContent = `v${manifest.version}`;

const showToast = (message) => {
  const toast = document.getElementById('toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 2000);
};

setupEmailReveal({
  button: document.getElementById('reveal-email-btn'),
  container: document.getElementById('email-display'),
  version: manifest.version,
  onCopy: () => showToast('Email copied')
});

const reportBugPanel = document.getElementById('report-bug');
const syncReportBugHighlight = () => {
  if (!reportBugPanel) return;
  const isTargeted = location.hash === '#report-bug'
    || new URLSearchParams(location.search).get('highlight') === 'report-bug';
  reportBugPanel.classList.toggle('onboarding-highlight', isTargeted);
  if (isTargeted) {
    setTimeout(() => reportBugPanel.scrollIntoView({ behavior: 'smooth', block: 'center' }), 150);
  }
};
syncReportBugHighlight();
window.addEventListener('hashchange', syncReportBugHighlight);

const applyStoredTheme = () => {
  chrome.storage.local.get({ youtubeTheme: '' }, (data) => {
    if (data.youtubeTheme) document.documentElement.dataset.theme = data.youtubeTheme;
  });
};
applyStoredTheme();

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.youtubeTheme) {
    document.documentElement.dataset.theme = changes.youtubeTheme.newValue;
  }
});
