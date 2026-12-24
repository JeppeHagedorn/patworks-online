// Sets the view that the address asks for (one page or stages). And shows a
// diagnostic when the page's modules never start: a file failed to
// load or parse, or start-up threw. app.js reports the failures it can catch
// itself; this covers the rest. A plain script, so it runs even when the
// module graph fails.
(function () {
  if (!document.currentScript.hasAttribute("data-views")) return; // (monitor.html has one view)
  var FIRST = "page"; // the view of a page opened for the first time: "page" or "stages"
  // The page in stages (stages.js): the view is set before anything is drawn. A stage in the address decides, then
  // ?view=stages or ?view=page (for this visit). Without either it is the view chosen last with the buttons, but not when
  // the page is loaded again or returned to: then it was one page, and stays so. Stages without a stage begin with the
  // first, and the address then says so.
  var stage = /^#stage=(.*)$/.exec(location.hash);
  var view = stage ? "stages" : (/[?&]view=(stages|page)(&|$)/.exec(location.search) || [])[1];
  if (!view) {
    var load = window.performance && performance.getEntriesByType && performance.getEntriesByType("navigation")[0];
    view = "page";
    if (!load || !/^(reload|back_forward)$/.test(load.type)) {
      try {
        view = localStorage.getItem("patworks-online:view:v1") || FIRST;
      } catch (error) {
        view = FIRST; // (no storage here)
      }
    }
  }
  if (view === "stages") {
    var known = /^(data|explore|splits|preprocess|select|model|compare|validate|predict|transfer|code)$/;
    document.documentElement.setAttribute("data-view", "stages");
    document.documentElement.setAttribute("data-stage", stage && known.test(stage[1]) ? stage[1] : "data");
    if (!stage) {
      var url = new URL(location.href);
      url.searchParams.delete("view");
      url.hash = "stage=data";
      try {
        history.replaceState(history.state, "", url.href);
      } catch (error) {
        location.hash = "stage=data"; // (a frame may refuse the other)
      }
    }
  }
})();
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
