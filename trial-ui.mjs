// Runs before Jellyfin Web. Keep this self-contained and compatible with the TV browser.
// Only one Quick Connect attempt per document. Reloading discards the old page's
// timers before the viewer can request another code. Never inspect a code or session.
export function installTrialUI(doc, reload, later) {
  var started = false
  var retryReady = false
  doc.addEventListener('click', function (event) {
    var button = event.target.closest && event.target.closest('.btnQuick')
    if (!button) return
    if (!started) {
      started = true
      later(function () {
        retryReady = true
        button.textContent = 'Reload to retry Quick Connect'
      }, 5000)
      return
    }
    event.preventDefault()
    event.stopImmediatePropagation()
    if (retryReady) {
      retryReady = false
      reload()
    }
  }, true)
}

export const trialHead = `<style>
.card.show-animation .cardBox {
  transition: none !important;
  will-change: auto !important;
}
.card.show-animation:focus > .cardBox {
  transform: none !important;
  outline: 0.2em solid white !important;
  outline-offset: 0.1em;
}
</style><script>
localStorage.setItem('layout','tv');
(${installTrialUI.toString()})(document,function(){location.reload()},window.setTimeout.bind(window));
</script>`
