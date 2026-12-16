// Shows a diagnostic when the page's modules never start: a file failed to
// load or parse, or start-up threw. app.js reports the failures it can catch
// itself; this covers the rest. A plain script, so it runs even when the
// module graph fails.
(function () {
  var shown = false;
  function box() {
    return document.getElementById("error");
  }
  function show(title, detail, fatal) {
    if (window.patworksPage || !box()) return;
    var b = box();
    if (shown && !fatal) return;
    shown = true;
    if (fatal) {
      var engine = document.getElementById("engine");
      if (engine) engine.textContent = "Not running";
    }
    b.textContent = "";
    var strong = document.createElement("strong");
    strong.textContent = title;
    b.append(strong, " " + detail);
    b.hidden = false;
  }
  window.addEventListener(
    "error",
    function (event) {
      var target = event.target;
      if (target && target.tagName === "SCRIPT") {
        show("PATworks Online could not start.", "A script did not load: " + (target.src || "inline") + ", or one of the modules it imports. Reload the page; if it persists, the files on the server are incomplete.", true);
      } else if (event.message) {
        show("PATworks Online could not start.", "A script failed: " + event.message + ".", true);
      }
    },
    true,
  );
  window.addEventListener("unhandledrejection", function (event) {
    var reason = event.reason;
    show("PATworks Online could not start.", "Start-up failed: " + (reason && reason.message ? reason.message : String(reason)) + ".", true);
  });
  // Slow connections: say so, without declaring failure; app.js hides this
  // message as soon as the first model is fitted.
  window.setTimeout(function () {
    if (!window.patworksPage && box() && box().hidden) {
      show("Still loading.", "The page has not finished starting after 30 seconds; on a slow connection that can be normal.", false);
    }
  }, 30000);
})();
