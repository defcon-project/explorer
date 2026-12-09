// The Google tag's command queue. The app configures the tag itself (src/utils/analytics.ts), with
// the page type in place of the address bar (and docs/configuration.md, "Analytics").
window.dataLayer = window.dataLayer || [];
window.gtag = function gtag() {
  window.dataLayer.push(arguments);
};
window.gtag('js', new Date());
